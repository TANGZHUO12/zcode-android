package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/**
 * NAS 工具站（桌面上的「NAS辅助-实测」，源码在仓库的 nas/）的客户端：配对、体检、修、清空、设置、状态。
 * 都是局域网里的普通 HTTP，走用户填的那个地址；除了 /info 和 /pair-code，其余要带钥匙。
 *
 * 工具站的约定见 nas/说明.md 第九节。这里只做设置页要用的那几个，不碰模型用的 MCP 通道。
 */
object NasClient {
    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS) // 体检要跑一会儿（dpkg 查一遍）
        .writeTimeout(20, TimeUnit.SECONDS)
        .build()

    private val json = Json { ignoreUnknownKeys = true }

    /**
     * 用户填的地址 → 工具站的根地址：没写协议就补 http://；没写端口就补 8787。
     * 只接受局域网地址（私有 IPv4、localhost、.local），因为网络安全配置为 NAS 放开了明文 HTTP，
     * 不能让它变成「什么 HTTP 地址都能连」。
     *
     * 地址用 OkHttp 的解析器拆开、看它的主机名，和之后发请求时是同一套规则（2026-12-08 修）。原来是按「:」截字符串、
     * 再拿原文拼回去：`http://192.168.1.5:8787@别的域名` 截出来的是 192.168.1.5，检查通过，而网络库实际连的是
     * 「@」后面那个域名。
     */
    fun baseOf(input: String): String {
        val text = input.trim().trimEnd('/')
        if (text.isEmpty()) return ""
        val withScheme = if (text.contains("://")) text else "http://$text"
        val scheme = withScheme.substringBefore("://").lowercase()
        if (scheme != "http" && scheme != "https") throw NasError(StringsSettings.NAS_ADDRESS_SCHEME)
        // 端口是不是用户自己写的：写了就照用，没写补 8787。解析器给的是协议的默认端口，分不出「没写」和「写了默认值」。
        val authority = withScheme.substringAfter("://").substringBefore('/').substringBefore('?').substringBefore('#')
        val explicitPort = authority.substringAfterLast(':', "").toIntOrNull() != null
        val url = withScheme.toHttpUrlOrNull() ?: throw NasError(StringsSettings.NAS_ADDRESS_INVALID)
        if (!isLanHost(url.host)) throw NasError(StringsSettings.NAS_ADDRESS_NOT_LAN)
        val host = if (':' in url.host) "[${url.host}]" else url.host
        return "${url.scheme}://$host:${if (explicitPort) url.port else 8787}"
    }

    /** 局域网地址：localhost、.local 的名字，或者私有/链路本地 IPv4。 */
    internal fun isLanHost(host: String): Boolean {
        val name = host.lowercase()
        if (name == "localhost" || name.endsWith(".local")) return true
        val parts = name.split('.')
        if (parts.size != 4) return false
        val numbers = parts.map { it.toIntOrNull()?.takeIf { value -> value in 0..255 } ?: return false }
        return when {
            numbers[0] == 10 -> true
            numbers[0] == 127 -> true
            numbers[0] == 192 && numbers[1] == 168 -> true
            numbers[0] == 172 && numbers[1] in 16..31 -> true
            numbers[0] == 169 && numbers[1] == 254 -> true
            else -> false
        }
    }

    /** 一句话的错误（给设置页显示）。 */
    class NasError(override val message: String, val status: Int = 0) : Exception(message)

    private suspend fun get(url: String, token: String? = null): JsonObject = request(url, "GET", null, token)

    private suspend fun post(url: String, body: String = "{}", token: String? = null): JsonObject = request(url, "POST", body, token)

    private suspend fun request(url: String, method: String, body: String?, token: String?): JsonObject = withContext(Dispatchers.IO) {
        val builder = Request.Builder().url(url)
        if (token != null) builder.header("Authorization", "Bearer $token")
        if (method == "POST") builder.post((body ?: "{}").toRequestBody("application/json".toMediaType())) else builder.get()
        http.newCall(builder.build()).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val message = runCatching { json.parseToJsonElement(text).jsonObject["error"]?.jsonPrimitive?.content }.getOrNull()
                throw NasError(message ?: "HTTP ${response.code}", response.code)
            }
            runCatching { json.parseToJsonElement(text).jsonObject }.getOrElse { JsonObject(emptyMap()) }
        }
    }

    /** 「这个地址上是不是 NAS 工具站、现在能不能配对」。不用钥匙。 */
    suspend fun info(base: String): JsonObject = get("$base/info")

    /** 配对：只在盒子启动后的一小段时间里给。mode 是 necessary / strong。 */
    suspend fun pairCode(base: String, mode: String): JsonObject = get("$base/pair-code?mode=$mode")

    /** 体检。 */
    suspend fun health(base: String, token: String): JsonObject = get("$base/health", token)

    /** 小修。 */
    suspend fun repair(base: String, token: String): JsonObject = post("$base/repair", token = token)

    /** 重置回空盒子（工具保留设置、装的工具都会没）。 */
    suspend fun cleanup(base: String, token: String): JsonObject = post("$base/cleanup", token = token)

    /** 工具保留多久：{toolTtlHours, defaultHours, choices}。 */
    suspend fun settings(base: String, token: String): JsonObject = get("$base/settings", token)

    /** 改工具保留时长（小时；0 = 不自动清）。返回改完的值。 */
    suspend fun setToolTtl(base: String, token: String, hours: Int): JsonObject =
        post("$base/settings", buildJsonObject { put("toolTtlHours", hours) }.toString(), token)

    /** 「NAS 现在在干什么」：正在跑、排队、传文件。设置页显示状态用。 */
    suspend fun status(base: String, token: String): JsonObject = get("$base/status", token)

    /** NAS 工具站的下载包（一个压缩包，谁都能下载；放在腾讯云上，见 nas/ 的说明）。 */
    const val PACKAGE_URL = "https://tuyaos-update-1443675672.cos.ap-guangzhou.myqcloud.com/apps/zcode-nas/zcode-nas.zip"

    /** 下载工具站压缩包，写进调用方给的输出流（用户选的保存位置）。返回字节数。 */
    suspend fun downloadPackage(output: java.io.OutputStream): Long = withContext(Dispatchers.IO) {
        http.newCall(Request.Builder().url(PACKAGE_URL).build()).execute().use { response ->
            if (!response.isSuccessful) throw NasError("HTTP ${response.code}", response.code)
            val body = response.body ?: throw NasError(StringsSettings.NAS_PACKAGE_EMPTY)
            var total = 0L
            body.byteStream().use { input -> total = input.copyTo(output) }
            total
        }
    }
}
