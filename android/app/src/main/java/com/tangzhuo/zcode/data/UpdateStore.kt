package com.tangzhuo.zcode.data

import android.content.Context
import android.util.Log
import com.tangzhuo.zcode.BuildConfig
import com.tangzhuo.zcode.build.ApkInstaller
import com.tangzhuo.zcode.build.InstallFailure
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/** 检查更新时出的错：message 直接显示给用户。 */
class UpdateError(message: String) : Exception(message)

/**
 * 检查更新（用户 2026-12-06 要求）：设置 → 通用最底下，显示版本号，旁边能检查更新、下载、安装。
 *
 * 清单放在腾讯云 COS 上（竖屏版的目录是 `apps/tuya-zcode-android/`，不是方屏版的 `apps/tuya-zcode/`；发布流程见 skill「腾讯云上传」）：
 * `channel` / `versionCode` / `versionName` / `apkUrl` / `sha256` / `sizeBytes` / `changelog` / `publishedAt`。
 * 判断「有没有新版本」只看清单里的 `versionCode` 是不是比手机上这个包的大——和系统判断降级用的是同一个号，
 * 所以「检查更新说有新版」和「能装上去」是同一件事。
 *
 * 安装包下载到 App 自己的缓存目录，边下边算 SHA-256，和清单里的对上才留下；安装交给 [ApkInstaller]，
 * 和「在手机上编安卓 App」的 `zc install` 走同一条路：系统的安装会话 + 确认框，用户点「安装」才真的装。
 * 覆盖安装不丢数据的前提是这个包和已装的同包名、同签名——出包脚本每次都核对签名指纹（docs/03「发新版」）。
 */
class UpdateStore(private val context: Context) {
    enum class Phase { Idle, Checking, UpToDate, Available, Downloading, Downloaded, Failed }

    data class Info(
        val versionCode: Long,
        val versionName: String,
        val apkUrl: String,
        val sha256: String,
        val sizeBytes: Long,
        val changelog: String,
    )

    data class State(
        val phase: Phase = Phase.Idle,
        val info: Info? = null,
        val error: String? = null,
        /** 下载进度 0..1；不知道总大小时是 -1。 */
        val progress: Float = 0f,
        val downloadedBytes: Long = 0,
        val totalBytes: Long = 0,
        /** 下载好、等待安装的文件。 */
        val file: File? = null,
        /** 失败是因为还没开「安装自己编出来的 App」的权限（界面上据此多给一句去哪儿开）。 */
        val needsInstallPermission: Boolean = false,
    )

    private val _state = MutableStateFlow(State())
    val state: StateFlow<State> = _state.asStateFlow()

    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    private val json = Json { ignoreUnknownKeys = true }

    /** 手机上这个包的内部版本号（构建时的 versionCode；系统判断降级用的也是它）。 */
    val currentVersionCode: Long
        get() = BuildConfig.VERSION_CODE.toLong()

    /** 检查：读清单、比版本。已经在检查或下载时什么都不做。 */
    suspend fun check() {
        val phase = _state.value.phase
        if (phase == Phase.Checking || phase == Phase.Downloading) return
        _state.update { it.copy(phase = Phase.Checking, error = null, needsInstallPermission = false) }
        try {
            val text = withContext(Dispatchers.IO) {
                val request = Request.Builder()
                    .url(MANIFEST_URL)
                    // 服务端已经设了 no-cache；客户端再明确一次，免得中间任何一层缓存了旧清单。
                    .header("Cache-Control", "no-cache")
                    .build()
                http.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) throw UpdateError("检查更新失败：服务器返回 HTTP ${response.code}")
                    response.body?.string() ?: throw UpdateError("检查更新失败：服务器返回了空内容")
                }
            }
            val info = parseManifest(text)
            if (info != null && info.versionCode > currentVersionCode) {
                _state.update { it.copy(phase = Phase.Available, info = info) }
            } else {
                _state.update { it.copy(phase = Phase.UpToDate, info = null) }
            }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            Log.w(TAG, "check for updates failed", error)
            _state.update { it.copy(phase = Phase.Failed, error = messageOf(error), needsInstallPermission = false) }
        }
    }

    /** 下载清单里说的安装包：下到缓存目录，校验 SHA-256 和大小。 */
    suspend fun download() {
        val info = _state.value.info ?: return
        if (_state.value.phase == Phase.Downloading) return
        _state.update { it.copy(phase = Phase.Downloading, progress = 0f, downloadedBytes = 0, totalBytes = info.sizeBytes, error = null) }
        try {
            val file = withContext(Dispatchers.IO) {
                val dir = File(context.cacheDir, "updates").apply { mkdirs() }
                val target = File(dir, "tuya-zcode-${safeName(info.versionName)}.apk")
                // 先写 .part，校验通过再改名：断了、校验不过都不会留下一个看着像好的文件。
                val temp = File(dir, "${target.name}.part")
                temp.delete()
                val digest = MessageDigest.getInstance("SHA-256")
                var total = info.sizeBytes
                var read = 0L
                val request = Request.Builder().url(info.apkUrl).build()
                http.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) throw UpdateError("下载失败：服务器返回 HTTP ${response.code}")
                    val body = response.body ?: throw UpdateError("下载失败：服务器没有返回内容")
                    if (body.contentLength() > 0) total = body.contentLength()
                    body.byteStream().use { input ->
                        temp.outputStream().use { output ->
                            val buffer = ByteArray(64 * 1024)
                            while (true) {
                                val count = input.read(buffer)
                                if (count < 0) break
                                output.write(buffer, 0, count)
                                digest.update(buffer, 0, count)
                                read += count
                                _state.update {
                                    it.copy(
                                        progress = if (total > 0) read.toFloat() / total else -1f,
                                        downloadedBytes = read,
                                        totalBytes = total,
                                    )
                                }
                            }
                        }
                    }
                }
                if (info.sizeBytes > 0 && read != info.sizeBytes) {
                    temp.delete()
                    throw UpdateError("下载不完整（${read} / ${info.sizeBytes} 字节），请重试")
                }
                val actual = digest.digest().joinToString("") { "%02x".format(it) }
                if (info.sha256.isNotBlank() && !actual.equals(info.sha256, ignoreCase = true)) {
                    temp.delete()
                    throw UpdateError("下载的文件校验没过（SHA-256 和清单不一致），已删除；请重试")
                }
                target.delete()
                if (!temp.renameTo(target)) throw UpdateError("下载好了，但没能存到 ${target.name}")
                target
            }
            _state.update { it.copy(phase = Phase.Downloaded, file = file, progress = 1f) }
        } catch (error: CancellationException) {
            throw error
        } catch (error: Throwable) {
            Log.w(TAG, "download of the update failed", error)
            _state.update { it.copy(phase = Phase.Failed, error = messageOf(error), needsInstallPermission = false) }
        }
    }

    /**
     * 安装下载好的包：交给系统安装器（和 `zc install` 同一条路），系统随后弹确认框，用户点「安装」才装。
     * 还没开「安装自己编出来的 App」的权限时，把这一项标出来，界面上提示去哪儿开。
     */
    fun install() {
        val file = _state.value.file ?: return
        try {
            ApkInstaller(context).request(file.path, launch = true)
            // 和 zc install 一样：请求发出去了，后面由系统确认框和 InstallResultReceiver 接手。
            _state.update { it.copy(error = null, needsInstallPermission = false) }
        } catch (error: InstallFailure) {
            _state.update {
                it.copy(
                    phase = Phase.Failed,
                    error = error.message,
                    needsInstallPermission = error.code == "permission_required",
                )
            }
        } catch (error: Throwable) {
            _state.update { it.copy(phase = Phase.Failed, error = messageOf(error), needsInstallPermission = false) }
        }
    }

    /** 把状态放回「检查完了、有新版本」，下载失败之后重试用。 */
    fun backToAvailable() {
        val info = _state.value.info ?: return
        _state.update { it.copy(phase = Phase.Available, error = null, progress = 0f, needsInstallPermission = false, info = info) }
    }

    companion object {
        private const val TAG = "UpdateStore"

        /**
         * 更新清单的地址（腾讯云 COS 上的 version.json）：桶还是原来那个，目录是 `apps/tuya-zcode-android/`
         * （用户 2026-12-07 建的，竖屏版 1.5.3 起专用；安装包也放这个目录）。
         *
         * ⚠ 不能写成 `apps/tuya-zcode/version.json`：那是方屏版（两台方屏机）的目录，上面的包不是给竖屏手机的，
         * 这边「检查更新」读到它会推错包。单测钉着这一条（UpdateStoreTest）。桶里别的目录是别的 App 的，不要动。
         */
        const val MANIFEST_URL = "https://tuyaos-update-1443675672.cos.ap-guangzhou.myqcloud.com/apps/tuya-zcode-android/version.json"

        /**
         * 解析清单；字段不对时抛 [UpdateError]。versionCode 或 apkUrl 缺了就当没有新版本（返回 null）。
         * 单测直接测这个函数（不联网）。
         */
        fun parseManifest(text: String, json: Json = Json { ignoreUnknownKeys = true }): Info? {
            val doc = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull()
                ?: throw UpdateError("检查更新失败：服务器返回的不是有效的清单")
            val versionCode = doc.long("versionCode") ?: return null
            val apkUrl = doc.str("apkUrl").orEmpty()
            if (apkUrl.isBlank()) return null
            return Info(
                versionCode = versionCode,
                versionName = doc.str("versionName") ?: "新版本",
                apkUrl = apkUrl,
                sha256 = doc.str("sha256").orEmpty(),
                sizeBytes = doc.long("sizeBytes") ?: 0L,
                changelog = doc.str("changelog").orEmpty(),
            )
        }

        /** 文件名里只留安全字符（版本名是发布时填的，别让它带出路径分隔符）。 */
        fun safeName(versionName: String): String =
            versionName.replace(Regex("[^A-Za-z0-9._-]"), "-").trim('-').ifEmpty { "update" }

        private fun messageOf(error: Throwable): String = when (error) {
            is UpdateError -> error.message ?: "检查更新失败"
            else -> "网络不通：${error.message ?: error::class.java.simpleName}"
        }
    }
}
