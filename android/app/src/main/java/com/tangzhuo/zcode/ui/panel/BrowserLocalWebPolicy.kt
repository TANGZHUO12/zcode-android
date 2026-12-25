package com.tangzhuo.zcode.ui.panel

import java.io.InputStream

/**
 * P0-1 纯 JVM 部分：浏览器本地请求（主 WebView / 离屏 / file:// / `.zcode-workspace.invalid`）的统一纯判定与「打开 fd 后复核」决策。
 *
 * 本地范围的来源（用户 2026-12-25 定，回到 1.7.7 的口径）：用户标签和模型标签都取**界面当前打开的任务**的工作区，
 * 不再核对发命令的是哪个会话。原先的核对要读桥对端进程的 `/proc/net/tcp` 连接和 `/proc/<pid>/cwd`，安卓 10 起普通应用
 * 读不到别的进程的这些信息，核对在真机上从未通过，结果本地 HTML 一律被拒。
 * 仍然保留的边界：模型不能借工具 arguments 换工作区；App 私有目录（当前工作区之外）、秘密目录和别的工作区一律拒绝；
 * Download / 共享存储按文件访问范围档位放行。已知取舍：后台会话里的模型可以经浏览器读到界面当前任务那个工作区的文件。
 */

// ── 本地 Web 请求纯判定与「打开 fd 后 readlink 复核」 ────────────────────────

internal data class WebRequestSpec(
    val scheme: String?,
    val host: String?,
    val encodedPath: String?,
    val port: Int = -1,
    val hasUserInfo: Boolean = false,
    val isServiceWorkerScript: Boolean = false,
)

/** 已打开的本地文件句柄：包含打开的流、fd 真实路径（`/proc/self/fd/N` readlink 结果）、fstat 是否普通文件。关闭 input 即释放 fd。 */
internal class OpenedLocalFile(
    val input: InputStream,
    val realPathFromFd: String?,
    val isRegularFile: Boolean,
) {
    fun closeQuietly() {
        runCatching { input.close() }
    }
}

internal interface LocalFileOpener {
    fun open(canonicalPath: String): OpenedLocalFile?
}

internal sealed interface LocalWebResponsePlan {
    /** 普通 http/https（含 127.0.0.1）交给 WebView 正常网络栈：Android 适配层返回 null。 */
    data object NetworkPassthrough : LocalWebResponsePlan

    /** 明确拒绝：Android 适配层必须返回非 null 的 403/404 WebResourceResponse（绝不回落网络或 file:// 加载）。 */
    data class Refuse(val statusCode: Int) : LocalWebResponsePlan

    /** 已通过前置 + 打开 fd 后 readlink 双重复核的本地文件流（带 no-store 响应头）。 */
    class Serve(
        val input: InputStream,
        val mimeType: String,
        val encoding: String?,
        val canonicalPath: String,
    ) : LocalWebResponsePlan
}

internal object BrowserLocalWebDecider {

    /** 本地虚拟响应统一响应头：强制不缓存，绝无 Set-Cookie，也绝不发 CORS 放行头（靠同源策略挡住跨工作区 fetch 读取）。 */
    fun responseHeaders(): Map<String, String> = mapOf(
        "Cache-Control" to "no-store",
        "Cross-Origin-Resource-Policy" to "same-origin",
    )

    /** 去掉 Set-Cookie（防御性工具函数，若未来包装其它响应头时也只剥 Set-Cookie，不清 Cookie 罐/存储/登录态）。 */
    fun stripSetCookie(headers: Map<String, String>): Map<String, String> =
        headers.filterKeys { !it.equals("Set-Cookie", ignoreCase = true) }

    /**
     * 统一请求判定：
     *  - 任何 `.zcode-workspace.invalid` 请求（含未注册 host、`http` 降级、ServiceWorker 脚本注册）：非放行即 Refuse(403/404)，绝不 NetworkPassthrough。
     *  - `file:` 一律 Refuse(403)。
     *  - 允许的工作区/授权 Download/按目录隔离的共享存储文件：先按虚拟 URL 解析，再 open fd，再 readlink fd 真实路径复核 policy 与 origin rootKind/根边界。
     *  - 普通 http/https（含 127.0.0.1）与其余普通 scheme：NetworkPassthrough（Android 返回 null，WebView 原行为不变）。
     */
    fun decide(
        spec: WebRequestSpec,
        policy: BrowserLocalScopePolicy,
        mapper: BrowserVirtualOriginMap,
        opener: LocalFileOpener,
    ): LocalWebResponsePlan {
        val isVirtualHost = BrowserVirtualOriginMap.isLocalVirtualHost(spec.host)
        if (isVirtualHost) {
            if (!policy.scope.allowLocalFiles) return LocalWebResponsePlan.Refuse(403)
            if (spec.isServiceWorkerScript) return LocalWebResponsePlan.Refuse(403) // 本地 origin 禁注册 ServiceWorker
            if (spec.scheme == null || !spec.scheme.equals("https", ignoreCase = true)) return LocalWebResponsePlan.Refuse(403) // http 降级必非 null 拒绝

            val resolved = mapper.resolveVirtualDetailed(
                scheme = spec.scheme,
                host = spec.host,
                encodedPath = spec.encodedPath,
                port = spec.port,
                hasUserInfo = spec.hasUserInfo,
            ) ?: return LocalWebResponsePlan.Refuse(403) // 未注册 host / 空段 / 编码逃逸 / 跨 rootKind / 越界：403，绝不返回 null

            val opened = runCatching { opener.open(resolved.canonicalPath) }.getOrNull()
                ?: return LocalWebResponsePlan.Refuse(404)

            // 打开 fd 之后：按 fd 的真实路径（/proc/self/fd/N readlink）重新过完整 policy 与 origin rootKind / 根边界。
            val verifiedPath = verifyOpenedFd(opened, resolved.binding, policy)
            if (verifiedPath == null) {
                opened.closeQuietly()
                return LocalWebResponsePlan.Refuse(403)
            }
            val mime = LocalPathRules.mimeTypeFor(verifiedPath)
            return LocalWebResponsePlan.Serve(
                input = opened.input,
                mimeType = mime,
                encoding = LocalPathRules.textEncodingFor(mime),
                canonicalPath = verifiedPath,
            )
        }

        // 非虚拟 host 的 file://：一律非 null 拒绝（配合 allowFileAccess=false 双保险，不给 WebView 任何直接读 file:// 的机会）。
        if (spec.scheme != null && spec.scheme.equals("file", ignoreCase = true)) {
            return LocalWebResponsePlan.Refuse(403)
        }

        return LocalWebResponsePlan.NetworkPassthrough
    }

    /**
     * 对已打开的 fd 复核：必须是普通文件（fstat），`/proc/self/fd/N` readlink 非空、非已删除文件标记（` (deleted)`），
     * canonical 后重新过 `policy.evaluate`，且 `rootKind == binding.kind`、canonical 在 `binding.canonicalRoot` 内。
     * 返回复核后的 canonical 路径；不通过返回 null（调用方负责 close fd 并回非 null 拒绝响应）。
     */
    fun verifyOpenedFd(
        opened: OpenedLocalFile,
        binding: BrowserVirtualOriginMap.RootBinding,
        policy: BrowserLocalScopePolicy,
    ): String? {
        if (!opened.isRegularFile) return null
        val raw = opened.realPathFromFd?.takeIf { it.isNotBlank() && '\u0000' !in it && !it.endsWith(" (deleted)") } ?: return null
        val canonical = LocalPathRules.canonicalPath(raw) ?: return null
        val postAllowed = policy.evaluate(canonical) as? LocalAccessDecision.Allowed ?: return null
        if (postAllowed.rootKind != binding.kind) return null
        if (!LocalPathRules.isWithinRoot(postAllowed.canonicalPath, binding.canonicalRoot)) return null
        return postAllowed.canonicalPath
    }

    /** ServiceWorker 发起（或已注册 SW 拦截）的请求：本地虚拟域名与 `file:` 一律 403，普通 http/https 保持原行为。 */
    fun decideServiceWorkerInterceptStatus(spec: WebRequestSpec): Int? {
        if (BrowserVirtualOriginMap.isLocalVirtualHost(spec.host)) return 403
        if (spec.scheme != null && spec.scheme.equals("file", ignoreCase = true)) return 403
        return null
    }

    /** 判断某个字符串 URL 是否是本地页面地址（file:// 或 `.zcode-workspace.invalid` host，大小写不敏感，容错非法字符串）。 */
    fun isLocalPageUrlString(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val lower = url.trim().lowercase()
        if (lower.startsWith("file:")) return true
        val schemeEnd = lower.indexOf("://")
        if (schemeEnd < 0) return false
        val afterAuthority = lower.substring(schemeEnd + 3)
        val hostPort = afterAuthority.substringBefore('/').substringBefore('?').substringBefore('#')
        val host = if (hostPort.startsWith('[')) {
            hostPort.substringBefore(']').removePrefix("[")
        } else {
            hostPort.substringBefore(':')
        }
        return BrowserVirtualOriginMap.isLocalVirtualHost(host)
    }
}
