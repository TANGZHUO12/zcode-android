package com.tangzhuo.zcode.data

import android.content.Context
import android.os.SystemClock
import android.util.Log
import com.tangzhuo.zcode.BuildConfig
import com.tangzhuo.zcode.build.ApkInstaller
import com.tangzhuo.zcode.build.InstallFailure
import com.tangzhuo.zcode.ui.StringsSettings
import com.tangzhuo.zcode.ui.Texts
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.ensureActive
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
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.coroutineContext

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
class UpdateStore private constructor(
    private val context: Context?,
    private val usageReporter: UsageReporter,
    private val manifestLoader: (suspend () -> String)?,
    private val promptStore: UpdatePromptStore,
    private val clock: () -> Long,
    private val versionCode: () -> Long,
    initialState: State = State(),
    requestInstall: ((path: String, launch: Boolean) -> Unit)? = null,
    canInstallPermission: (() -> Boolean)? = null,
) {
    /** 正式构造：检查更新的网络、提示记录、版本号和私有 SharedPreferences 都从这里来。 */
    constructor(context: Context) : this(
        context = context,
        usageReporter = UsageReporter(context),
        manifestLoader = null,
        promptStore = SharedPreferencesPromptStore(context),
        clock = { SystemClock.elapsedRealtime() },
        versionCode = { BuildConfig.VERSION_CODE.toLong() },
    )

    /**
     * 单测构造：不碰 Android Context / 网络，注入 fake 清单、提示记录、时钟和版本号。
     * 上报用的是真的 [UsageReporter]（里面再注入 fake transport / 编号存储），保证两条更新链走的是同一套逻辑。
     * install 的安装器调用与权限查询也可注入 fake（默认仍走真实 ApkInstaller）。
     */
    internal constructor(
        usageReporter: UsageReporter,
        manifestLoader: suspend () -> String,
        promptStore: UpdatePromptStore,
        clock: () -> Long = { 0L },
        versionCode: () -> Long = { 1L },
        initialState: State = State(),
        requestInstall: ((path: String, launch: Boolean) -> Unit)? = null,
        canInstallPermission: (() -> Boolean)? = null,
    ) : this(
        context = null,
        usageReporter = usageReporter,
        manifestLoader = manifestLoader,
        promptStore = promptStore,
        clock = clock,
        versionCode = versionCode,
        initialState = initialState,
        requestInstall = requestInstall,
        canInstallPermission = canInstallPermission,
    )

    private val requestInstallAction: (String, Boolean) -> Unit = requestInstall ?: { path, launch ->
        val appContext = requireNotNull(context) { "UpdateStore has no Context" }
        ApkInstaller(appContext).request(path, launch)
    }

    private val canInstallAction: () -> Boolean = canInstallPermission ?: {
        context?.packageManager?.canRequestPackageInstalls() ?: false
    }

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
        /** 正在后台把 APK 写进系统安装会话：用于防重入与按钮禁用；提交/失败/取消后复位。 */
        val installing: Boolean = false,
        /** 安装请求已提交系统（session.commit 成功），正等待用户在系统确认框里决定。 */
        val awaitingConfirmation: Boolean = false,
    )

    private val _state = MutableStateFlow(initialState)
    val state: StateFlow<State> = _state.asStateFlow()

    /** 非挂起小锁：一次完成 install 检查/文件存在/占位与整体 State 构造，不用 Mutex 排队。 */
    private val installLock = Any()

    /** 权限页返回 ON_RESUME 时只消费一次的「重查权限」标志；只查权限，不自动 install、不 check。 */
    private var recheckPermissionOnResume = false

    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()

    private val json = Json { ignoreUnknownKeys = true }

    /** 这一次打开查过没有：一次打开只查一次（界面转个屏、重建一下不算重新打开）。 */
    private var launchChecked = false
    private val openedAt = clock()

    /** 自动提示更新的那个框（用户 2026-12-09）：该提示的时候这里就是那个新版本，否则是 null。 */
    private val _prompt = MutableStateFlow<Info?>(null)
    val prompt: StateFlow<Info?> = _prompt.asStateFlow()

    /** 手机上这个包的内部版本号（构建时的 versionCode；系统判断降级用的也是它）。 */
    val currentVersionCode: Long
        get() = versionCode()

    /** 检查：读清单、比版本。已经在检查或下载时什么都不做。 */
    suspend fun check() {
        val phase = _state.value.phase
        if (phase == Phase.Checking || phase == Phase.Downloading) return
        _state.update { it.copy(phase = Phase.Checking, error = null, needsInstallPermission = false) }
        reportUsage()
        try {
            val info = fetchManifest()
            if (info != null) {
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

    /**
     * 关掉重开时查一次，有新版本就提示（用户 2026-12-09 要求的「自动提示更新」）：
     *  - 只在打开的时候查，运行中途不查；
     *  - 同一个新版本只提示一次，用户不理它，下次打开就不再提示；
     *  - 装了新版本之后重新计数（怎么算的见 [alreadyPrompted]）。
     * 出错（没网之类）就当没有新版本，不打扰；也不动设置里那张卡片（那是用户自己点「检查更新」才该变的地方）。
     */
    suspend fun checkOnLaunch() {
        if (launchChecked) return
        launchChecked = true
        reportUsage()
        val info = try {
            fetchManifest()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            Log.i(TAG, "update check at launch skipped: ${error.message}")
            null
        } ?: return
        // 打开之后隔了挺久才拿到结果（网络很慢，或者先在登录页停了一阵）：已经是运行中途了，这次不提示。
        if (clock() - openedAt > LAUNCH_WINDOW_MS) return
        if (alreadyPrompted(promptRecord(), currentVersionCode, info)) return
        promptStore.write(currentVersionCode, info.versionCode)
        _prompt.value = info
    }

    /** 提示框上的「以后再说」。 */
    fun dismissPrompt() {
        _prompt.value = null
    }

    /** 提示框上的「去更新」：转到设置的「常规」页，那里那张卡片直接就是「发现新版本」加「下载更新」。 */
    fun acceptPrompt() {
        val info = _prompt.value ?: return
        _prompt.value = null
        synchronized(installLock) {
            val current = _state.value
            _state.value = State(phase = Phase.Available, info = info, installing = current.installing)
        }
    }

    private fun promptRecord(): Pair<Long?, Long?> = promptStore.read()

    /**
     * 每次检查更新流程（自动 / 手动）都触发一次上报，但不等待它完成，也不让它的失败影响检查。
     * 上报只认 [UsageReporter] 里的统一入口；这里两个入口各自调一次，互不调用，避免重复接线。
     */
    private fun reportUsage() {
        try {
            usageReporter.report()
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (error: Throwable) {
            Log.w(TAG, "usage report failed to start", error)
        }
    }

    /** 读清单。有新版本就是它；没有（或清单里没写版本）是 null。 */
    private suspend fun fetchManifest(): Info? {
        val text = manifestLoader?.invoke() ?: fetchManifestText()
        return parseManifest(text)?.takeIf { it.versionCode > currentVersionCode }
    }

    /** 从 COS 读清单原文；单测里由 [manifestLoader] 注入，不联网。 */
    private suspend fun fetchManifestText(): String = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url(MANIFEST_URL)
            // 服务端已经设了 no-cache；客户端再明确一次，免得中间任何一层缓存了旧清单。
            .header("Cache-Control", "no-cache")
            .build()
        http.newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw UpdateError(StringsSettings.UPDATE_CHECK_HTTP.replace("{code}", response.code.toString()))
            response.body?.string() ?: throw UpdateError(StringsSettings.UPDATE_CHECK_EMPTY)
        }
    }

    /** 下载清单里说的安装包：下到缓存目录，校验 SHA-256 和大小。 */
    suspend fun download() {
        val info = _state.value.info ?: return
        if (_state.value.phase == Phase.Downloading) return
        _state.update { it.copy(phase = Phase.Downloading, progress = 0f, downloadedBytes = 0, totalBytes = info.sizeBytes, error = null, awaitingConfirmation = false) }
        try {
            val appContext = requireNotNull(context) { "UpdateStore has no Context" }
            val file = withContext(Dispatchers.IO) {
                val dir = File(appContext.cacheDir, "updates").apply { mkdirs() }
                val target = File(dir, "tuya-zcode-${safeName(info.versionName)}.apk")
                // 先写 .part，校验通过再改名：断了、校验不过都不会留下一个看着像好的文件。
                val temp = File(dir, "${target.name}.part")
                temp.delete()
                val digest = MessageDigest.getInstance("SHA-256")
                var total = info.sizeBytes
                var read = 0L
                val request = Request.Builder().url(info.apkUrl).build()
                http.newCall(request).execute().use { response ->
                    if (!response.isSuccessful) throw UpdateError(StringsSettings.UPDATE_DOWNLOAD_HTTP.replace("{code}", response.code.toString()))
                    val body = response.body ?: throw UpdateError(StringsSettings.UPDATE_DOWNLOAD_EMPTY)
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
                    throw UpdateError(StringsSettings.UPDATE_DOWNLOAD_INCOMPLETE.replace("{read}", read.toString()).replace("{total}", info.sizeBytes.toString()))
                }
                val actual = digest.digest().joinToString("") { "%02x".format(it) }
                if (info.sha256.isNotBlank() && !actual.equals(info.sha256, ignoreCase = true)) {
                    temp.delete()
                    throw UpdateError(StringsSettings.UPDATE_CHECKSUM_FAILED)
                }
                target.delete()
                if (!temp.renameTo(target)) throw UpdateError(StringsSettings.UPDATE_SAVE_FAILED.replace("{name}", target.name))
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
     * 安装下载好的包（协程入口，界面用 `scope.launch { install() }`）：IO 与 ApkInstaller.request 全在 [Dispatchers.IO]。
     *  - 防重入：同一把非挂起 [installLock] 里一次完成「检查 installing + 文件存在 + 置 installing=true」，后来者直接返回不排队（不用互斥队列）；
     *  - 进 IO 前已取消则 ensureActive 直接抛 CancellationException，安装器 0 调用；
     *  - 拷贝/提交期间协程被取消：若 request 已经提交成功（[submitted]），保留 awaitingConfirmation 等待系统确认，不自动重发；
     *  - 异常顺序：CancellationException 原样抛 → InstallFailure 权限/缺文件映射 → 普通失败保留 file 供重试；finally 必复位 installing。
     */
    suspend fun install() {
        withContext(Dispatchers.IO) {
            val submitted = AtomicBoolean(false)
            val file: File = synchronized(installLock) {
                coroutineContext.ensureActive()
                val current = _state.value
                if (current.installing) return@withContext
                val candidate = current.file ?: return@withContext
                if (!candidate.isFile) {
                    // 缓存 APK 缺失：清掉失效 file，提示重下（phase=Failed + file=null 时卡片给「下载更新」按钮），不调安装器。
                    _state.value = current.copy(
                        phase = Phase.Failed,
                        file = null,
                        error = StringsSettings.UPDATE_APK_MISSING_RETRY,
                        needsInstallPermission = false,
                        awaitingConfirmation = false,
                        installing = false,
                    )
                    return@withContext
                }
                _state.value = current.copy(
                    installing = true,
                    awaitingConfirmation = false,
                    error = null,
                    needsInstallPermission = false,
                )
                candidate
            }
            val callerContext = coroutineContext
            try {
                // 拷贝与 commit 不可被协程取消：在 NonCancellable 内做完再判外部取消，不放弃可能已提交的会话。
                withContext(NonCancellable) {
                    callerContext.ensureActive() // 进 IO / 调安装器前取消则安装器 0 调用
                    requestInstallAction(file.path, true)
                    // ApkInstaller.request 正常返回即代表 session.commit 已提交系统。
                    submitted.set(true)
                }
                callerContext.ensureActive()
                synchronized(installLock) {
                    _state.update {
                        it.copy(
                            phase = if (it.file != null) Phase.Downloaded else it.phase,
                            awaitingConfirmation = true,
                            error = null,
                            needsInstallPermission = false,
                        )
                    }
                }
            } catch (cancelled: CancellationException) {
                if (submitted.get()) {
                    // 拷贝/提交期间被取消但已提交系统：保留「等待确认」，finally 复位 installing，让用户取消后还能再点、不自动重发。
                    synchronized(installLock) {
                        _state.update { it.copy(awaitingConfirmation = true, needsInstallPermission = false) }
                    }
                }
                throw cancelled
            } catch (error: InstallFailure) {
                if (!submitted.get()) {
                    if (error.code == "not_found" || (error.code != "permission_required" && !file.isFile)) {
                        synchronized(installLock) {
                            _state.update {
                                it.copy(
                                    phase = Phase.Failed,
                                    file = null,
                                    error = StringsSettings.UPDATE_APK_MISSING_RETRY,
                                    needsInstallPermission = false,
                                    awaitingConfirmation = false,
                                )
                            }
                        }
                    } else {
                        synchronized(installLock) {
                            _state.update {
                                it.copy(
                                    phase = Phase.Failed,
                                    error = error.message,
                                    needsInstallPermission = error.code == "permission_required",
                                    awaitingConfirmation = false,
                                )
                            }
                            if (error.code == "permission_required") recheckPermissionOnResume = true
                        }
                    }
                }
            } catch (error: Throwable) {
                runCatching { Log.w(TAG, "install request failed", error) }
                if (!submitted.get()) {
                    // 存储满 / I/O 失败等普通失败：保留 file，便于直接重试。
                    synchronized(installLock) {
                        _state.update {
                            it.copy(
                                phase = Phase.Failed,
                                error = messageOf(error),
                                needsInstallPermission = false,
                                awaitingConfirmation = false,
                            )
                        }
                    }
                }
            } finally {
                synchronized(installLock) {
                    _state.update { it.copy(installing = false) }
                }
            }
        }
    }

    /** 用户点「去打开」安装权限设置页：标记下次 ON_RESUME 重查一次权限。 */
    fun markPermissionSettingsOpened() {
        synchronized(installLock) { recheckPermissionOnResume = true }
    }

    /**
     * 界面 ON_RESUME 回调：仅在标记待重查权限时消费一次标志并查一次权限。
     * 不自动 install、不调用 check()（避免额外安装与上报）。
     */
    fun onResume() {
        val shouldRecheck = synchronized(installLock) {
            if (!recheckPermissionOnResume) {
                false
            } else {
                recheckPermissionOnResume = false
                true
            }
        }
        if (!shouldRecheck) return
        val granted = runCatching { canInstallAction() }.getOrDefault(false)
        synchronized(installLock) {
            _state.update { current ->
                if (granted) {
                    current.copy(
                        needsInstallPermission = false,
                        error = if (current.needsInstallPermission && current.phase == Phase.Failed) null else current.error,
                    )
                } else {
                    current
                }
            }
        }
    }

    /** 把状态放回「检查完了、有新版本」，下载失败之后重试用。 */
    fun backToAvailable() {
        val info = _state.value.info ?: return
        synchronized(installLock) {
            _state.update { it.copy(phase = Phase.Available, error = null, progress = 0f, needsInstallPermission = false, info = info, awaitingConfirmation = false) }
        }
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
         * 单测直接测这个函数（不联网）。报错和缺省的版本名是给用户看的，文案在 ui/StringsSettings，按当前界面语言取。
         */
        fun parseManifest(text: String, json: Json = Json { ignoreUnknownKeys = true }): Info? {
            val doc = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull()
                ?: throw UpdateError(StringsSettings.UPDATE_CHECK_BAD_MANIFEST)
            val versionCode = doc.long("versionCode") ?: return null
            val apkUrl = doc.str("apkUrl").orEmpty()
            if (apkUrl.isBlank()) return null
            return Info(
                versionCode = versionCode,
                versionName = doc.str("versionName") ?: StringsSettings.UPDATE_VERSION_FALLBACK,
                apkUrl = apkUrl,
                sha256 = doc.str("sha256").orEmpty(),
                sizeBytes = doc.long("sizeBytes") ?: 0L,
                changelog = doc.str("changelog").orEmpty(),
            )
        }

        /** 文件名里只留安全字符（版本名是发布时填的，别让它带出路径分隔符）。 */
        fun safeName(versionName: String): String =
            versionName.replace(Regex("[^A-Za-z0-9._-]"), "-").trim('-').ifEmpty { "update" }

        internal const val KEY_PROMPTED_APP = "update-prompt-app"
        internal const val KEY_PROMPTED_TARGET = "update-prompted-target"

        /** 打开之后这么久以内才提示（引擎起来、连上服务端、读清单都算在里面）；超过就不提示了，那已经是运行中途。 */
        private const val LAUNCH_WINDOW_MS = 30_000L

        /**
         * 「提示过没有」：记录里存的是上次提示时「手机上装的版本号」和「那个新版本号」，两个都对上才算提示过。
         * 所以在同一个版本上，一个新版本只提示一次；装了新版本之后记录就对不上了，重新计数；又出了更新的版本也算新的一次。
         * 单测直接测这个函数（不联网、不碰设置）。
         */
        fun alreadyPrompted(record: Pair<Long?, Long?>?, installed: Long, target: Info): Boolean =
            record?.first == installed && record.second == target.versionCode

        private fun messageOf(error: Throwable): String = when (error) {
            is UpdateError -> error.message ?: Texts.UPDATE_FAILED
            else -> StringsSettings.UPDATE_NETWORK_ERROR.replace("{message}", error.message ?: error::class.java.simpleName)
        }
    }
}

/** 「更新提示过没有」的持久化；生产是原来的 `zcode-ui` 私有设置，单测用内存实现。 */
internal interface UpdatePromptStore {
    fun read(): Pair<Long?, Long?>
    fun write(installed: Long, target: Long)
}

private class SharedPreferencesPromptStore(context: Context) : UpdatePromptStore {
    private val prefs = context.getSharedPreferences("zcode-ui", Context.MODE_PRIVATE)

    override fun read(): Pair<Long?, Long?> =
        prefs.getString(UpdateStore.KEY_PROMPTED_APP, null)?.toLongOrNull() to
            prefs.getString(UpdateStore.KEY_PROMPTED_TARGET, null)?.toLongOrNull()

    override fun write(installed: Long, target: Long) {
        prefs.edit()
            .putString(UpdateStore.KEY_PROMPTED_APP, installed.toString())
            .putString(UpdateStore.KEY_PROMPTED_TARGET, target.toString())
            .apply()
    }
}
