package com.tangzhuo.zcode.ui.panel

import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest

/**
 * P0-1 浏览器本地文件范围策略与按工作区/目录隔离 host 的虚拟 origin 映射（纯 JVM，不依赖 android.*）。
 *
 * 口径：
 *  - Downloads 档 = 当前可信工作区 + 取得「所有文件访问」授权后的 Download；未授权 Download 不放行。
 *  - Storage 档可扩到共享外部存储（由 [BrowserLocalScope.sharedStorageRoots] 给出）的子目录，
 *    但 App 私有目录除当前可信工作区外仍拒绝；秘密/受保护路径永久拒绝。
 *  - [BrowserLocalScope.allowLocalFiles] 为 false（界面当前没有打开任务时的模型标签）时，一切本地文件一律拒绝。
 *  - 虚拟 origin 隔离：
 *      - 当前工作区独立 `ws-` host（绑定该工作区 canonical 根，kind=Workspace）；
 *      - 授权 Download 独立 `dl-` host（绑定 Download 目录，kind=Download，不覆盖整卷 sharedStorage 根）；
 *      - Storage 档共享存储**按顶层目录拆 `sr-` 绑定**（每个 sharedStorageRoot 下的直接子目录一个独立 host，`sr-` 绝不绑定整个存储卷根）。
 *    映射/解析双向都强制 `allowed.rootKind == binding.kind` 且路径落在 `binding.canonicalRoot` 内：
 *    因此 DCIM / Download 的 HTML 永远不可能在自己的 origin 上读到工作区根（也不会与别的工作区/目录同源）。
 *  - 根 `/`、`/system`、`/proc` 等系统/虚拟路径不参与任何根绑定，外部候选落在这些位置一律拒绝。
 *  - 永久受保护根列表任何一项 canonical 解析失败都整表置 null、全策略失败关闭，绝不用 `mapNotNull` 悄悄丢名单。
 */

internal enum class BrowserLocalScopeMode { Downloads, Storage }

internal enum class LocalFileRootKind { Workspace, Download, SharedStorage }

internal enum class LocalDenyReason {
    InvalidPath,
    AppDataUnavailable,
    ProtectedOrSecret,
    AppPrivateOutsideWorkspace,
    OutsideScope,
}

internal sealed interface LocalAccessDecision {
    data class Allowed(val canonicalPath: String, val rootKind: LocalFileRootKind) : LocalAccessDecision
    data class Denied(val reason: LocalDenyReason) : LocalAccessDecision
}

/**
 * @param allowLocalFiles 本地文件总开关：界面当前没有打开任务时的模型标签置 false，只允许普通 http/https，本地文件全拒。
 */
internal data class BrowserLocalScope(
    val mode: BrowserLocalScopeMode,
    val appDataDir: String,
    val workspacePath: String?,
    val downloadPath: String?,
    val downloadAuthorized: Boolean,
    val sharedStorageRoots: List<String> = emptyList(),
    val extraAppPrivateRoots: List<String> = emptyList(),
    val allowLocalFiles: Boolean = true,
)

/** 路径与编码纯函数工具：不读文件内容、不写文件，只对路径字符串与存在的符号链接做解析。 */
internal object LocalPathRules {

    fun canonicalPath(path: String?): String? {
        if (path.isNullOrEmpty() || path.indexOf('\u0000') >= 0) return null
        val file = File(path)
        if (!file.isAbsolute) return null
        return runCatching { file.canonicalPath }.getOrNull()
            ?.takeIf { it.isNotEmpty() && '\u0000' !in it }
    }

    /** 路径段边界的包含判断（canonical 路径）。 */
    fun isWithinRoot(canonicalTarget: String, canonicalRoot: String): Boolean {
        if (canonicalTarget.isEmpty() || canonicalRoot.isEmpty()) return false
        val normalizedRoot = canonicalRoot.trimEnd('/').ifEmpty { "/" }
        if (canonicalTarget == normalizedRoot) return true
        val prefix = if (normalizedRoot == "/") "/" else "$normalizedRoot/"
        return canonicalTarget.startsWith(prefix)
    }

    fun isDirectChildOf(canonicalTarget: String, canonicalParent: String): Boolean {
        if (canonicalTarget.isEmpty() || canonicalParent.isEmpty()) return false
        val normalizedParent = canonicalParent.trimEnd('/').ifEmpty { "/" }
        if (canonicalTarget == normalizedParent || !isWithinRoot(canonicalTarget, normalizedParent)) return false
        val prefix = if (normalizedParent == "/") "/" else "$normalizedParent/"
        val relative = canonicalTarget.removePrefix(prefix)
        return relative.isNotEmpty() && '/' !in relative && relative != "." && relative != ".."
    }

    /** Android 系统分区与内核虚拟文件系统根：不能当工作区根、Download 根或共享存储根，也不会在任何档位下被浏览器本地读取。 */
    private val SYSTEM_VIRTUAL_ROOTS = listOf(
        "/system", "/proc", "/sys", "/dev", "/vendor", "/apex", "/product", "/system_ext",
        "/odm", "/sbin", "/bin", "/etc", "/root", "/boot", "/metadata", "/debug_ramdisk",
    )

    fun isSystemOrVirtualPath(canonicalPath: String): Boolean {
        if (canonicalPath.isEmpty() || canonicalPath == "/") return true
        // 大小写不敏感兜底：大小写不敏感文件系统上 /system 可能被 canonical 成 /System（桌面 APFS）或绕过字符串大小写比较。
        val lower = canonicalPath.lowercase()
        return SYSTEM_VIRTUAL_ROOTS.any { root -> isWithinRoot(lower, root) }
    }

    /** 严格百分号解码一段完整路径（可含 `/` 分隔符）：解一次 UTF-8，拒绝畸形编码、NUL、控制字符与反斜杠。 */
    private fun decodePathBytesStrict(raw: String, rejectPercentInDecoded: Boolean, rejectSlashInSegment: Boolean): String? {
        val bytes = ByteArrayOutputStream(raw.length)
        var index = 0
        while (index < raw.length) {
            val char = raw[index]
            if (char == '%') {
                if (index + 2 >= raw.length) return null
                val high = Character.digit(raw[index + 1], 16)
                val low = Character.digit(raw[index + 2], 16)
                if (high < 0 || low < 0) return null
                bytes.write((high shl 4) or low)
                index += 3
            } else {
                if (char.isHighSurrogate()) {
                    if (index + 1 >= raw.length || !raw[index + 1].isLowSurrogate()) return null
                    val pair = raw.substring(index, index + 2)
                    bytes.write(pair.toByteArray(Charsets.UTF_8))
                    index += 2
                } else if (char.isLowSurrogate()) {
                    return null
                } else {
                    bytes.write(char.toString().toByteArray(Charsets.UTF_8))
                    index++
                }
            }
        }
        val decoded = runCatching {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes.toByteArray()))
                .toString()
        }.getOrNull() ?: return null

        for (c in decoded) {
            if (c.code < 0x20 || c.code == 0x7F || c == '\\' || (rejectSlashInSegment && c == '/')) return null
        }
        if (rejectPercentInDecoded && RESIDUAL_ESCAPE.containsMatchIn(decoded)) return null
        return decoded
    }

    private val RESIDUAL_ESCAPE = Regex("%[0-9A-Fa-f]{2}")

    /** 严格解码虚拟 URL 的单个原始路径段（拒绝空段、`.`、`..`、分隔符、NUL、二次编码残留）。 */
    fun decodeSegmentStrict(rawSegment: String): String? {
        if (rawSegment.isEmpty()) return null
        val decoded = decodePathBytesStrict(rawSegment, rejectPercentInDecoded = true, rejectSlashInSegment = true) ?: return null
        if (decoded.isEmpty() || decoded == "." || decoded == "..") return null
        return decoded
    }

    /** `file://` URL 字符串 → 本地绝对路径（只取 path，解一次编码，拒绝非空非 localhost authority / userInfo / 反斜杠 / NUL）。 */
    fun localPathFromFileUrl(rawUrl: String?): String? {
        if (rawUrl.isNullOrEmpty() || '\u0000' in rawUrl || '\\' in rawUrl) return null
        val uri = runCatching { URI(rawUrl) }.getOrNull() ?: return null
        if (uri.scheme == null || !uri.scheme.equals("file", ignoreCase = true)) return null
        val authority = uri.rawAuthority
        if (authority != null && authority.isNotEmpty() && !authority.equals("localhost", ignoreCase = true)) return null
        if (uri.rawUserInfo != null) return null
        val rawPath = uri.rawPath ?: return null
        if (rawPath.isEmpty() || !rawPath.startsWith("/")) return null
        val decoded = decodePathBytesStrict(rawPath, rejectPercentInDecoded = false, rejectSlashInSegment = false) ?: return null
        if (decoded.isEmpty() || !decoded.startsWith("/")) return null
        return decoded
    }

    fun encodeSegment(segment: String): String {
        val out = StringBuilder(segment.length)
        for (byte in segment.toByteArray(Charsets.UTF_8)) {
            val value = byte.toInt() and 0xFF
            val char = value.toChar()
            if (value < 0x80 && (char in 'A'..'Z' || char in 'a'..'z' || char in '0'..'9' || char in "-._~")) {
                out.append(char)
            } else {
                out.append('%').append(HEX[value shr 4]).append(HEX[value and 0x0F])
            }
        }
        return out.toString()
    }

    private const val HEX = "0123456789ABCDEF"

    fun mimeTypeFor(path: String): String {
        val name = path.substringAfterLast('/')
        val ext = name.substringAfterLast('.', "").lowercase()
        return MIME_TYPES[ext] ?: "application/octet-stream"
    }

    fun textEncodingFor(mimeType: String): String? =
        if (mimeType.startsWith("text/") || mimeType == "application/json" || mimeType == "image/svg+xml") "utf-8" else null

    private val MIME_TYPES = mapOf(
        "html" to "text/html", "htm" to "text/html", "css" to "text/css",
        "js" to "text/javascript", "mjs" to "text/javascript", "json" to "application/json", "map" to "application/json",
        "wasm" to "application/wasm", "svg" to "image/svg+xml",
        "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "gif" to "image/gif",
        "webp" to "image/webp", "bmp" to "image/bmp", "ico" to "image/x-icon", "avif" to "image/avif",
        "woff" to "font/woff", "woff2" to "font/woff2", "ttf" to "font/ttf", "otf" to "font/otf",
        "txt" to "text/plain", "md" to "text/plain", "pdf" to "application/pdf",
        "mp4" to "video/mp4", "webm" to "video/webm", "mp3" to "audio/mpeg", "wav" to "audio/wav",
    )
}

/** 浏览器本地文件范围策略：所有判断基于 canonical 路径、路径段边界与永久受保护名单。 */
internal class BrowserLocalScopePolicy(val scope: BrowserLocalScope) {

    private fun canonicalNonRootPath(path: String?): String? =
        LocalPathRules.canonicalPath(path)?.takeIf { it != "/" }

    // 声明顺序即初始化顺序：被依赖的属性都在依赖它的属性之前初始化。
    val canonicalAppData: String? = canonicalNonRootPath(scope.appDataDir)
        ?.takeIf { !LocalPathRules.isSystemOrVirtualPath(it) }

    private val extraAppPrivateCanonical: List<String> =
        scope.extraAppPrivateRoots.mapNotNull { canonicalNonRootPath(it) }.distinct()

    val canonicalSharedStorageRoots: List<String> = scope.sharedStorageRoots
        .mapNotNull { canonicalNonRootPath(it) }
        .filter { shared ->
            !LocalPathRules.isSystemOrVirtualPath(shared) &&
                (canonicalAppData == null ||
                    (!LocalPathRules.isWithinRoot(canonicalAppData, shared) && !LocalPathRules.isWithinRoot(shared, canonicalAppData)))
        }
        .distinct()

    /** Download 根：非 `/`、非系统路径、不碰 App 私有根、且不包含整个共享存储卷根（防 `dl-` 退化成整卷 origin）。 */
    val canonicalDownload: String? = canonicalNonRootPath(scope.downloadPath)
        ?.takeIf { dl ->
            !LocalPathRules.isSystemOrVirtualPath(dl) &&
                (canonicalAppData == null ||
                    (!LocalPathRules.isWithinRoot(dl, canonicalAppData) && !LocalPathRules.isWithinRoot(canonicalAppData, dl))) &&
                canonicalSharedStorageRoots.none { shared -> LocalPathRules.isWithinRoot(shared, dl) }
        }

    /**
     * App 私有根下秘密/受保护根的 canonical 列表：绝不用 `mapNotNull` 丢名单——
     * 任何一项解析失败或解析成 `/` 都整表返回 null，让 [evaluate] 全部失败关闭（AppDataUnavailable）。
     */
    private val protectedCanonicalRoots: List<String>? = run {
        val appRoot = canonicalAppData ?: return@run null
        val out = ArrayList<String>(PERMANENT_PROTECTED_RELATIVE_ROOTS.size)
        for (rel in PERMANENT_PROTECTED_RELATIVE_ROOTS) {
            val c = LocalPathRules.canonicalPath(File(appRoot, rel).path)?.takeIf { it != "/" } ?: return@run null
            out.add(c)
        }
        out.distinct()
    }

    /**
     * 同时按规范化（未解软链）绝对路径保护受保护路径名本身：即使受保护目录被换成软链指向别处，原名路径也永远拒绝。
     * 基根同时取 canonicalAppData 与原始 scope.appDataDir（规范化但不解软链）：兼容 `/var`↔`/private/var`、
     * `/data/user/0`↔`/data/data` 两种前缀写法传入的调用方路径。
     */
    private val lexicalProtectedPaths: List<String>? = canonicalAppData?.let { appRoot ->
        val bases = LinkedHashSet<String>()
        bases.add(appRoot)
        val rawBase = runCatching {
            val candidate = File(scope.appDataDir)
            if (candidate.isAbsolute && '\u0000' !in scope.appDataDir) candidate.normalize().path else null
        }.getOrNull()
        if (rawBase != null) bases.add(rawBase)
        bases.flatMap { base -> PERMANENT_PROTECTED_RELATIVE_ROOTS.map { rel -> File(base, rel).normalize().path } }.distinct()
    }

    val canonicalWorkspace: String? = computeCanonicalWorkspace()

    private fun computeCanonicalWorkspace(): String? {
        if (!scope.allowLocalFiles) return null
        val raw = scope.workspacePath ?: return null
        val real = LocalPathRules.canonicalPath(raw) ?: return null
        val appRoot = canonicalAppData ?: return null
        if (!File(real).isDirectory) return null
        val protectedRoots = protectedCanonicalRoots ?: return null

        // 根 `/`、`/system`、`/proc` 等系统/虚拟路径一律不可作工作区（含外部项目候选）。
        if (LocalPathRules.isSystemOrVirtualPath(real)) return null
        // 候选落在受保护根内、或候选把受保护根吞进自己内部，都拒绝。
        if (protectedRoots.any { LocalPathRules.isWithinRoot(real, it) || LocalPathRules.isWithinRoot(it, real) }) return null

        // 候选若是任一 extraAppPrivateRoot 本身或其祖先（含把 extraAppPrivateRoots 的祖先目录当外部工作区）一律拒绝。
        if (extraAppPrivateCanonical.any { LocalPathRules.isWithinRoot(it, real) }) return null

        val inAppPrivate = LocalPathRules.isWithinRoot(real, appRoot) ||
            extraAppPrivateCanonical.any { LocalPathRules.isWithinRoot(real, it) }
        if (inAppPrivate) {
            val workspacesParent = LocalPathRules.canonicalPath(File(appRoot, INTERNAL_WORKSPACES_RELATIVE_DIR).path)
                ?: return null
            return if (LocalPathRules.isDirectChildOf(real, workspacesParent)) real else null
        }

        // 外部项目候选（App 私有之外）：拒绝 appRoot 自身/祖先、.zcode 根、Download 根本身或祖先、sharedStorage 根本身或祖先。
        if (LocalPathRules.isWithinRoot(appRoot, real)) return null
        val zcodeHome = LocalPathRules.canonicalPath(File(appRoot, INTERNAL_ZCODE_HOME_RELATIVE_DIR).path)
        if (zcodeHome != null && LocalPathRules.isWithinRoot(zcodeHome, real)) return null
        if (canonicalDownload != null && LocalPathRules.isWithinRoot(canonicalDownload, real)) return null
        if (canonicalSharedStorageRoots.any { LocalPathRules.isWithinRoot(it, real) }) return null
        return real
    }

    fun evaluate(rawPath: String?): LocalAccessDecision {
        if (!scope.allowLocalFiles) return LocalAccessDecision.Denied(LocalDenyReason.OutsideScope)
        val appRoot = canonicalAppData ?: return LocalAccessDecision.Denied(LocalDenyReason.AppDataUnavailable)
        val protectedRoots = protectedCanonicalRoots ?: return LocalAccessDecision.Denied(LocalDenyReason.AppDataUnavailable)

        // 词法保护路径名前置拦截（软链改名也挡）。
        if (rawPath != null && '\u0000' !in rawPath && File(rawPath).isAbsolute) {
            val lexical = runCatching { File(rawPath).normalize().path }.getOrNull()
            if (lexical != null && lexicalProtectedPaths?.any { LocalPathRules.isWithinRoot(lexical, it) } == true) {
                return LocalAccessDecision.Denied(LocalDenyReason.ProtectedOrSecret)
            }
        }

        val real = LocalPathRules.canonicalPath(rawPath) ?: return LocalAccessDecision.Denied(LocalDenyReason.InvalidPath)
        if (LocalPathRules.isSystemOrVirtualPath(real)) return LocalAccessDecision.Denied(LocalDenyReason.ProtectedOrSecret)
        if (protectedRoots.any { LocalPathRules.isWithinRoot(real, it) }) {
            return LocalAccessDecision.Denied(LocalDenyReason.ProtectedOrSecret)
        }

        val inWorkspace = canonicalWorkspace?.let { LocalPathRules.isWithinRoot(real, it) } == true
        val inPrivate = LocalPathRules.isWithinRoot(real, appRoot) ||
            extraAppPrivateCanonical.any { LocalPathRules.isWithinRoot(real, it) }
        if (inPrivate && !inWorkspace) {
            return LocalAccessDecision.Denied(LocalDenyReason.AppPrivateOutsideWorkspace)
        }
        if (inWorkspace) return LocalAccessDecision.Allowed(real, LocalFileRootKind.Workspace)

        val inDownload = scope.downloadAuthorized && canonicalDownload?.let { LocalPathRules.isWithinRoot(real, it) } == true
        if (inDownload) return LocalAccessDecision.Allowed(real, LocalFileRootKind.Download)

        if (scope.mode == BrowserLocalScopeMode.Storage &&
            canonicalSharedStorageRoots.any { LocalPathRules.isWithinRoot(real, it) }) {
            return LocalAccessDecision.Allowed(real, LocalFileRootKind.SharedStorage)
        }

        return LocalAccessDecision.Denied(LocalDenyReason.OutsideScope)
    }

    fun isAllowed(rawPath: String?): Boolean = evaluate(rawPath) is LocalAccessDecision.Allowed

    companion object {
        private const val INTERNAL_WORKSPACES_RELATIVE_DIR = "files/home/.zcode/workspace"
        private const val INTERNAL_ZCODE_HOME_RELATIVE_DIR = "files/home/.zcode"

        /** 永久拒绝的相对 App 数据目录路径（28 项，目录或具体文件按段边界匹配）。 */
        val PERMANENT_PROTECTED_RELATIVE_ROOTS: List<String> = listOf(
            "files/engine",
            "files/bin",
            "files/run",
            "files/run/private",
            "files/logs",
            "files/build-tools",
            "files/go",
            "files/gcc",
            "files/cmake",
            "files/share",
            "files/protoc",
            "files/poppler",
            "files/gdb",
            "files/signing",
            "files/certs",
            "files/chaquopy",
            "files/chaquopy-ext",
            "files/adbw",
            "files/cli",
            "files/cli-home",
            "files/vault",
            "shared_prefs",
            "databases",
            "lib",
            "files/home/.zcode/v2",
            "files/home/.git-credentials",
            "files/home/.zcode/git-credentials.json",
            "files/home/.zcode/cli/config.json",
        )
    }
}

/**
 * 虚拟地址映射：URL 根 `/` 对应各绑定的 canonical 根目录。
 * 每个 host 独立 origin；所有虚拟 host 都在 `.zcode-workspace.invalid` 下，绝不与 `appassets.androidplatform.net`、回环或真实站点共用 origin。
 */
internal class BrowserVirtualOriginMap(
    val scope: BrowserLocalScope,
    val policy: BrowserLocalScopePolicy = BrowserLocalScopePolicy(scope),
) {
    internal data class RootBinding(val host: String, val canonicalRoot: String, val kind: LocalFileRootKind)

    /** 一次解析成功后的绑定与目标：供拦截器在打开 fd 后按同一 binding 复核 rootKind / 根包含。 */
    internal data class ResolvedVirtual(val canonicalPath: String, val binding: RootBinding)

    private val bindings: List<RootBinding> = run {
        if (!scope.allowLocalFiles) return@run emptyList()
        val list = ArrayList<RootBinding>()
        policy.canonicalWorkspace?.let { list.add(RootBinding(workspaceHost(it), it, LocalFileRootKind.Workspace)) }
        if (scope.downloadAuthorized) {
            policy.canonicalDownload?.let { list.add(RootBinding(downloadHost(it), it, LocalFileRootKind.Download)) }
        }
        if (scope.mode == BrowserLocalScopeMode.Storage) {
            // 共享存储按顶层目录拆 `sr-` 绑定：绝不把 sharedStorage 整卷根注册成一个 origin。
            for (sharedRoot in policy.canonicalSharedStorageRoots) {
                val children = runCatching { File(sharedRoot).listFiles()?.toList() }.getOrNull().orEmpty()
                for (child in children) {
                    if (!child.isDirectory) continue
                    val canonicalChild = LocalPathRules.canonicalPath(child.path) ?: continue
                    // 只收仍在 sharedRoot 内的真实子目录（软链逃逸出 sharedRoot 的子目录不注册），且非系统路径。
                    if (canonicalChild == sharedRoot || !LocalPathRules.isWithinRoot(canonicalChild, sharedRoot)) continue
                    if (LocalPathRules.isSystemOrVirtualPath(canonicalChild)) continue
                    if (canonicalChild == policy.canonicalWorkspace) continue // 当前工作区只用 ws- origin
                    list.add(RootBinding(sharedStorageHost(canonicalChild), canonicalChild, LocalFileRootKind.SharedStorage))
                }
            }
        }
        list
    }

    private val byHost: Map<String, RootBinding> = run {
        bindings.groupBy { it.host }
            .filterValues { group ->
                group.map { Pair(it.canonicalRoot, it.kind) }.distinct().size == 1
            }
            .mapValues { (_, group) -> group.first() }
    }

    fun currentWorkspaceHost(): String? =
        bindings.firstOrNull { it.kind == LocalFileRootKind.Workspace }?.host

    fun isRegisteredVirtualHost(host: String?): Boolean =
        host != null && byHost.containsKey(host.lowercase())

    /** 本地文件 → 虚拟 HTTPS 地址（无 query/fragment）；范围外、受保护、无对应隔离 origin 绑定的一律 null。 */
    fun toVirtualUrl(rawPath: String?): String? {
        if (!scope.allowLocalFiles) return null
        val allowed = policy.evaluate(rawPath) as? LocalAccessDecision.Allowed ?: return null
        val candidates = bindings.filter { binding ->
            binding.kind == allowed.rootKind &&
                byHost[binding.host] == binding &&
                LocalPathRules.isWithinRoot(allowed.canonicalPath, binding.canonicalRoot)
        }
        val binding = candidates.maxByOrNull { it.canonicalRoot.length } ?: return null
        val prefix = binding.canonicalRoot.trimEnd('/') + "/"
        if (!allowed.canonicalPath.startsWith(prefix)) return null
        val relative = allowed.canonicalPath.removePrefix(prefix)
        if (relative.isEmpty()) return null
        val segments = relative.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." }) return null
        return "$SCHEME://${binding.host}/${segments.joinToString("/") { LocalPathRules.encodeSegment(it) }}"
    }

    /**
     * 所有 `file://` 与裸绝对路径（`/` 开头）入口先过这里：转成虚拟 URL，失败返回 null 由调用方明确拒绝。
     * 其它带协议 URL（http/https 等）不在这里转换（返回 null 表示非本地输入）。
     */
    fun toVirtualUrlFromInput(target: String?): String? {
        val text = target?.trim() ?: return null
        if (text.isEmpty() || '\u0000' in text) return null
        if (text.startsWith("/")) return toVirtualUrl(text)
        val colon = text.indexOf(':')
        if (colon > 0) {
            val scheme = text.substring(0, colon)
            if (scheme.equals("file", ignoreCase = true) && scheme.all { it.isLetter() }) {
                val path = LocalPathRules.localPathFromFileUrl(text) ?: return null
                return toVirtualUrl(path)
            }
        }
        return null
    }

    fun resolveVirtualUrl(rawUrl: String?): String? {
        if (rawUrl.isNullOrEmpty() || '\u0000' in rawUrl) return null
        val uri = runCatching { URI(rawUrl) }.getOrNull() ?: return null
        return resolveVirtualParts(
            scheme = uri.scheme,
            host = uri.host,
            encodedPath = uri.rawPath,
            port = uri.port,
            hasUserInfo = uri.rawUserInfo != null,
        )
    }

    fun resolveVirtualParts(
        scheme: String?,
        host: String?,
        encodedPath: String?,
        port: Int = -1,
        hasUserInfo: Boolean = false,
    ): String? = resolveVirtualDetailed(scheme, host, encodedPath, port, hasUserInfo)?.canonicalPath

    /**
     * 解析虚拟 URL 组件到本地 canonical 路径与命中的 binding：
     * 只认 `https`、默认端口、无 userInfo、已注册 host；严格拒绝空段/`.`/`..`/编码分隔符/二次编码。
     * **强制 `allowed.rootKind == binding.kind`** 且 canonical 路径落在 `binding.canonicalRoot` 内——
     * 跨根软链、嵌套根（如 `/sdcard` 下的 Download/工作区）都不能把别的 rootKind 的文件挂到本 origin 下。
     */
    fun resolveVirtualDetailed(
        scheme: String?,
        host: String?,
        encodedPath: String?,
        port: Int = -1,
        hasUserInfo: Boolean = false,
    ): ResolvedVirtual? {
        if (!scope.allowLocalFiles) return null
        if (scheme == null || !scheme.equals(SCHEME, ignoreCase = true)) return null
        if (host.isNullOrEmpty() || hasUserInfo || (port != -1 && port != 443)) return null
        val binding = byHost[host.lowercase()] ?: return null
        if (encodedPath.isNullOrEmpty() || !encodedPath.startsWith("/") || encodedPath.length == 1) return null

        val rawSegments = encodedPath.substring(1).split('/')
        if (rawSegments.isEmpty() || rawSegments.any { it.isEmpty() }) return null
        val decodedSegments = ArrayList<String>(rawSegments.size)
        for (raw in rawSegments) {
            decodedSegments.add(LocalPathRules.decodeSegmentStrict(raw) ?: return null)
        }

        val candidate = File(binding.canonicalRoot, decodedSegments.joinToString("/")).path
        val allowed = policy.evaluate(candidate) as? LocalAccessDecision.Allowed ?: return null
        if (allowed.rootKind != binding.kind) return null
        if (!LocalPathRules.isWithinRoot(allowed.canonicalPath, binding.canonicalRoot)) return null
        return ResolvedVirtual(allowed.canonicalPath, binding)
    }

    companion object {
        const val SCHEME = "https"
        const val HOST_DOMAIN = "zcode-workspace.invalid"
        const val HOST_SUFFIX = ".zcode-workspace.invalid"

        fun workspaceHost(canonicalWorkspacePath: String): String = hostWithPrefix("ws-", canonicalWorkspacePath)

        fun downloadHost(canonicalDownloadPath: String): String = hostWithPrefix("dl-", canonicalDownloadPath)

        fun sharedStorageHost(canonicalSharedDirectoryPath: String): String =
            hostWithPrefix("sr-", canonicalSharedDirectoryPath)

        /** 判断 host 是否属于我们的本地虚拟域名（含未注册子域名、裸域、FQDN 尾点写法，用于兜底非 null 403/404）。 */
        fun isLocalVirtualHost(host: String?): Boolean {
            if (host.isNullOrEmpty()) return false
            val lower = host.lowercase().trimEnd('.')
            if (lower.isEmpty()) return false
            return lower == HOST_DOMAIN || lower.endsWith(HOST_SUFFIX)
        }

        private fun hostWithPrefix(prefix: String, canonicalPath: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(canonicalPath.toByteArray(Charsets.UTF_8))
            val hex = buildString(32) {
                for (i in 0 until 16) {
                    val value = digest[i].toInt() and 0xFF
                    append("0123456789abcdef"[value shr 4])
                    append("0123456789abcdef"[value and 0x0F])
                }
            }
            return "$prefix$hex$HOST_SUFFIX"
        }
    }
}
