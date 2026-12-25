package com.tangzhuo.zcode.ui.panel

import android.content.Context
import android.net.Uri
import android.os.Environment
import android.os.ParcelFileDescriptor
import android.system.Os
import android.system.OsConstants
import android.util.Log
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import com.tangzhuo.zcode.engine.EnginePrefs
import com.tangzhuo.zcode.engine.FileAccessScope
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.attribute.BasicFileAttributes

/**
 * 从 Android 当前设置与系统状态构造浏览器本地范围（每次现问：设置档位、「所有文件访问」授权可随时变化）。
 * 用户标签和模型标签的 `workspacePath` 同源，都是界面当前打开的任务的工作区（口径见 BrowserLocalWebPolicy.kt 文件头）。
 */
@Suppress("DEPRECATION")
internal fun defaultBrowserLocalScope(
    context: Context,
    workspacePath: String?,
    allowLocalFiles: Boolean = true,
): BrowserLocalScope {
    val appContext = context.applicationContext ?: context
    val mode = if (EnginePrefs.fileAccessScope(appContext) == FileAccessScope.Storage) {
        BrowserLocalScopeMode.Storage
    } else {
        BrowserLocalScopeMode.Downloads
    }
    val sharedRoot = runCatching { Environment.getExternalStorageDirectory().absolutePath }.getOrNull()
    val extraPrivate: List<String> = buildList<String> {
        runCatching {
            appContext.getExternalFilesDirs(null)?.forEach { f: File? -> f?.absolutePath?.let { p: String -> add(p) } }
        }
        runCatching {
            appContext.externalCacheDirs?.forEach { f: File? -> f?.absolutePath?.let { p: String -> add(p) } }
        }
        runCatching {
            appContext.externalMediaDirs?.forEach { f: File? -> f?.absolutePath?.let { p: String -> add(p) } }
        }
        runCatching {
            appContext.obbDir?.absolutePath?.let { p: String -> add(p) }
        }
        if (sharedRoot != null) {
            add("$sharedRoot/Android/data/${appContext.packageName}")
            add("$sharedRoot/Android/obb/${appContext.packageName}")
        }
    }.filter { it.isNotBlank() }.distinct()

    return BrowserLocalScope(
        mode = mode,
        appDataDir = appContext.applicationInfo.dataDir ?: File(appContext.filesDir, "..").absolutePath,
        workspacePath = workspacePath,
        downloadPath = runCatching {
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).absolutePath
        }.getOrNull(),
        downloadAuthorized = runCatching { Environment.isExternalStorageManager() }.getOrDefault(false),
        sharedStorageRoots = listOfNotNull(sharedRoot),
        extraAppPrivateRoots = extraPrivate,
        allowLocalFiles = allowLocalFiles,
    )
}

/**
 * Android 本地文件打开器：先 NOFOLLOW lstat 确认普通文件，再打开 fd，随后 `Os.fstat(fd)` + `readlink("/proc/self/fd/N")`
 * 取内核认定的 fd 真实 inode 路径，交给纯策略层在**打开后**复核。返回的流关闭即关闭底层 fd。
 */
internal object AndroidLocalFileOpener : LocalFileOpener {
    override fun open(canonicalPath: String): OpenedLocalFile? {
        // 打开前 lstat 一次确保目标是普通文件（挡住命名管道/设备节点阻塞打开）。
        val preAttrs = runCatching {
            Files.readAttributes(File(canonicalPath).toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        }.getOrNull() ?: return null
        if (!preAttrs.isRegularFile || preAttrs.isSymbolicLink) return null

        val pfd = runCatching {
            ParcelFileDescriptor.open(File(canonicalPath), ParcelFileDescriptor.MODE_READ_ONLY)
        }.getOrNull() ?: return null

        try {
            val stat = Os.fstat(pfd.fileDescriptor)
            if (!OsConstants.S_ISREG(stat.st_mode)) {
                runCatching { pfd.close() }
                return null
            }
            val fdInt = pfd.fd
            val linkTarget = runCatching { Os.readlink("/proc/self/fd/$fdInt") }.getOrNull()
            // AutoCloseInputStream 接管 pfd：WebView 消费完/关闭流时自动释放 fd（下面失败路径在它创建前已 return/close）。
            val stream = ParcelFileDescriptor.AutoCloseInputStream(pfd)
            return OpenedLocalFile(stream, linkTarget, true)
        } catch (_: Exception) {
            runCatching { pfd.close() }
            return null
        }
    }
}

/**
 * 主 WebView 与离屏渲染器共用的非空本地虚拟 host 拦截器（同一实现实例逻辑、同一 [BrowserLocalWebDecider]）：
 *  - `.zcode-workspace.invalid`（含未注册 host、`http` 降级）：永远返回非 null 的 200/403/404，绝不返回 null 放去真实网络；
 *  - `file://`：永远返回非 null 403；
 *  - 普通 http/https（含 127.0.0.1）：返回 null，交 WebView 正常网络处理（不清 Cookie / WebView 存储 / 登录态）；
 *  - 本地响应带 `Cache-Control: no-store`，剥净 `Set-Cookie`（从不生成 Set-Cookie），不发 CORS 放行头。
 */
internal class BrowserLocalWebGuard(
    private val scopeProvider: () -> BrowserLocalScope,
    private val opener: LocalFileOpener = AndroidLocalFileOpener,
) {
    private class Cached(val scope: BrowserLocalScope, val policy: BrowserLocalScopePolicy, val mapper: BrowserVirtualOriginMap)

    @Volatile
    private var cached: Cached? = null

    private fun current(): Cached {
        val scope = scopeProvider()
        val hit = cached
        if (hit != null && hit.scope == scope) return hit
        return synchronized(this) {
            val again = cached
            if (again != null && again.scope == scopeProvider()) {
                again
            } else {
                val scopeNow = scopeProvider()
                val policy = BrowserLocalScopePolicy(scopeNow)
                val created = Cached(scopeNow, policy, BrowserVirtualOriginMap(scopeNow, policy))
                cached = created
                created
            }
        }
    }

    fun currentMapper(): BrowserVirtualOriginMap = current().mapper

    fun currentPolicy(): BrowserLocalScopePolicy = current().policy

    fun toVirtualUrlForInput(input: String?): String? = current().mapper.toVirtualUrlFromInput(input)

    fun isVirtualUrlCurrentlyAllowed(uri: Uri): Boolean = current().mapper.resolveVirtualParts(
        scheme = uri.scheme,
        host = uri.host,
        encodedPath = uri.encodedPath,
        port = uri.port,
        hasUserInfo = uri.userInfo != null,
    ) != null

    fun isStringVirtualUrlCurrentlyAllowed(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return false
        return isVirtualUrlCurrentlyAllowed(uri)
    }

    /** 主 WebView / 离屏 `shouldInterceptRequest` 入口：非虚拟、非 file:// 返回 null 交调用方网络栈（或调用方自定义 intercept）。 */
    fun intercept(request: WebResourceRequest): WebResourceResponse? {
        val plan = BrowserLocalWebDecider.decide(specFrom(request), current().policy, current().mapper, opener)
        return when (plan) {
            LocalWebResponsePlan.NetworkPassthrough -> null
            is LocalWebResponsePlan.Refuse -> denyResponse(plan.statusCode)
            is LocalWebResponsePlan.Serve -> {
                try {
                    WebResourceResponse(plan.mimeType, plan.encoding, 200, "OK", BrowserLocalWebDecider.responseHeaders(), plan.input)
                } catch (_: Exception) {
                    runCatching { plan.input.close() }
                    denyResponse(404)
                }
            }
        }
    }

    companion object {
        private const val TAG = "BrowserLocalGuard"
        private val serviceWorkerLock = Any()
        @Volatile
        private var serviceWorkerInstalled = false

        fun specFrom(request: WebResourceRequest): WebRequestSpec {
            val uri = request.url
            val swHeader = request.requestHeaders?.keys?.any { it.equals("Service-Worker", ignoreCase = true) } == true
            return WebRequestSpec(
                scheme = uri?.scheme,
                host = uri?.host,
                encodedPath = uri?.encodedPath,
                port = uri?.port ?: -1,
                hasUserInfo = uri?.userInfo != null,
                isServiceWorkerScript = swHeader,
            )
        }

        /** 非 null 403/404：响应体不携带任何本地内容，带 `Cache-Control: no-store`，绝无 Set-Cookie。 */
        fun denyResponse(statusCode: Int): WebResourceResponse {
            val code = if (statusCode == 404) 404 else 403
            val reason = if (code == 404) "Not Found" else "Forbidden"
            val headers = BrowserLocalWebDecider.responseHeaders()
            return WebResourceResponse("text/plain", "utf-8", code, reason, headers, ByteArrayInputStream(ByteArray(0)))
        }

        fun serviceWorkerIntercept(request: WebResourceRequest): WebResourceResponse? {
            val status = BrowserLocalWebDecider.decideServiceWorkerInterceptStatus(specFrom(request)) ?: return null
            return denyResponse(status)
        }

        /**
         * 给进程内 WebView 装 ServiceWorkerClient：
         * 本地虚拟域名与 `file://` 由 SW 发出的请求一律回非 null 403；普通 http/https 的 SW 请求返回 null 保持原行为。
         * 本地 origin 的 SW 脚本注册请求本身在主拦截器里已被 403 禁掉，这里再兜住任何历史遗留 SW。
         * 不清 Cookie、不清 localStorage / WebView 存储、不清登录态。
         */
        fun ensureServiceWorkerPolicy() {
            if (serviceWorkerInstalled) return
            synchronized(serviceWorkerLock) {
                if (serviceWorkerInstalled) return
                try {
                    ServiceWorkerController.getInstance().setServiceWorkerClient(object : ServiceWorkerClient() {
                        override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? =
                            serviceWorkerIntercept(request)
                    })
                    serviceWorkerInstalled = true
                } catch (problem: Throwable) {
                    Log.w(TAG, "ServiceWorkerClient 安装失败：本地 origin 仍有 allowFileAccess=false 与逐请求拦截兜底", problem)
                }
            }
        }
    }
}
