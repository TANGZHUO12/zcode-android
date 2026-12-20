package com.tangzhuo.zcode.data

import android.content.Context
import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * 使用上报（安卓侧）：
 *  - 每次检查更新（自动 / 手动）触发一次上报，把本机独立的安装编号发给服务端，云端按编号去重。
 *  - 安装编号第一次使用时随机生成一个 UUID，用同步 [android.content.SharedPreferences.Editor.commit] 写进
 *    App 私有的 SharedPreferences，确认保存成功后才发送；覆盖升级不丢，之后一直复用同一个编号。
 *  - 只发送 `{"installationId":"..."}`，不带账号、设备、聊天、工作区、硬件或版本信息，也不在客户端记任何计数。
 *  - 上报在独立的 IO 作用域里跑，不等待、不阻塞更新检查；任何失败只记日志，不弹错误、不改变更新检查状态。
 *
 * 接口：`POST /v1/usage/report`，请求体 JSON 只有 `installationId`。地址集中在 [USAGE_REPORT_ENDPOINT]，
 * 留空时完全不发送。
 */
class UsageReporter internal constructor(
    private val store: InstallationIdStore,
    private val transport: UsageTransport,
    private val endpoint: String,
    dispatcher: CoroutineDispatcher,
) {
    /** 生产环境：私有 SharedPreferences + 短超时 OkHttp + IO 线程。 */
    constructor(context: Context) : this(
        store = SharedPreferencesInstallationIdStore(context),
        transport = OkHttpUsageTransport(),
        endpoint = USAGE_REPORT_ENDPOINT,
        dispatcher = Dispatchers.IO,
    )

    private val scope = CoroutineScope(SupervisorJob() + dispatcher)

    /**
     * 触发一次上报（不挂起调用方）。读取/生成编号、写入、发送都放到 [dispatcher] 上做；
     * 这里只做地址是否可用的同步判断，任何异常都在内部消化并记日志。
     */
    fun report() {
        if (endpoint.isBlank()) return
        if (endpoint.toHttpUrlOrNull()?.isHttps != true) {
            Log.w(TAG, "usage report skipped: endpoint must be an HTTPS URL")
            return
        }
        try {
            scope.launch {
                try {
                    val id = installationId() ?: return@launch
                    transport.post(endpoint, bodyFor(id))
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (error: Throwable) {
                    Log.w(TAG, "usage report failed", error)
                }
            }
        } catch (error: Throwable) {
            // 启动协程本身出错也不能影响检查更新。
            Log.w(TAG, "usage report could not start", error)
        }
    }

    /**
     * 取本机安装编号；没有就生成 UUID 并同步保存，保存失败返回 null（本次不发送）。
     * 同步块防止并发检查流程在第一次使用时生成两个不同编号；已有编号永远不重新生成。
     */
    private fun installationId(): String? = synchronized(ID_LOCK) {
        val saved = store.read()?.takeIf { it.isNotBlank() }
        if (saved != null) return saved
        val fresh = UUID.randomUUID().toString()
        val savedOk = try {
            store.write(fresh)
        } catch (error: Throwable) {
            Log.w(TAG, "cannot persist installation id", error)
            false
        }
        if (!savedOk) {
            Log.w(TAG, "usage report skipped: installation id was not saved")
            return null
        }
        fresh
    }

    private fun bodyFor(id: String): String = buildJsonObject { put("installationId", id) }.toString()

    companion object {
        private const val TAG = "UsageReporter"

        /**
         * 使用上报接口的完整 HTTPS 地址（`POST /v1/usage/report`）。
         * 客户端部署后由主会话在这里填入真实 URL，例如 `https://example.com/v1/usage/report`；
         * 留空时不发送任何请求，也不会生成/保存安装编号。
         */
        const val USAGE_REPORT_ENDPOINT = "https://zcode-usage-d2gv8o9eb3eea6dbb.service.tcloudbase.com/usage-api/v1/usage/report"

        internal const val PREFS_NAME = "zcode-usage"
        internal const val KEY_INSTALLATION_ID = "installation-id"

        private val ID_LOCK = Any()
    }
}

/** 安装编号的持久化（生产是 App 私有 SharedPreferences，测试用内存实现）。 */
internal interface InstallationIdStore {
    fun read(): String?
    /** 同步保存；必须返回是否真的保存成功。 */
    fun write(id: String): Boolean
}

/** 上报请求的发送（生产是 OkHttp，测试注入 fake transport，绝不联网）。 */
internal fun interface UsageTransport {
    fun post(endpoint: String, jsonBody: String)
}

/** `zcode-usage` 私有文件里只存一个安装编号；用 commit() 同步落盘，成功后才上报。 */
private class SharedPreferencesInstallationIdStore(context: Context) : InstallationIdStore {
    private val prefs = context.getSharedPreferences(UsageReporter.PREFS_NAME, Context.MODE_PRIVATE)

    override fun read(): String? = prefs.getString(UsageReporter.KEY_INSTALLATION_ID, null)

    override fun write(id: String): Boolean =
        prefs.edit().putString(UsageReporter.KEY_INSTALLATION_ID, id).commit()
}

/** 短超时、小请求体、只走 HTTPS；非 2xx 也只记日志不抛给界面。 */
private class OkHttpUsageTransport : UsageTransport {
    private val client = OkHttpClient.Builder()
        .connectTimeout(3, TimeUnit.SECONDS)
        .writeTimeout(3, TimeUnit.SECONDS)
        .readTimeout(3, TimeUnit.SECONDS)
        .callTimeout(5, TimeUnit.SECONDS)
        .build()

    private val jsonType = "application/json; charset=utf-8".toMediaType()

    override fun post(endpoint: String, jsonBody: String) {
        val request = Request.Builder()
            .url(endpoint)
            .post(jsonBody.toRequestBody(jsonType))
            .header("Accept", "application/json")
            .build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                Log.w("UsageReporter", "usage report rejected: HTTP ${response.code}")
            }
        }
    }
}
