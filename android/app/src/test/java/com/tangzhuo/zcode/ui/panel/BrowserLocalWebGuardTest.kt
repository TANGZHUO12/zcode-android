package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.file.Files

/**
 * [BrowserLocalWebDecider]、[BrowserLocalScopePolicy] 与 [BrowserVirtualOriginMap] 的纯 JVM 测试：
 * 不依赖 android.net.Uri / WebView（Mac 单测可跑），用沙箱文件和模拟 opener 覆盖打开 fd 后换链、撤销授权、拦截器非 null 兜底，
 * 以及「只有当前工作区可读、App 私有目录与别的工作区一律拒绝」的范围矩阵。
 * 模型标签取哪个工作区由 [BrowserSession] 决定（与用户标签同源：界面当前打开的任务），那一层依赖 WebView，不在纯 JVM 测试里。
 */
class BrowserLocalWebGuardTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private lateinit var appDir: File
    private lateinit var wsA: File
    private lateinit var wsB: File
    private lateinit var shared: File
    private lateinit var downloadDir: File
    private lateinit var dcimDir: File

    private fun setupSandbox() {
        appDir = tmp.newFolder("app")
        wsA = File(appDir, "files/home/.zcode/workspace/wsA").apply { mkdirs() }
        wsB = File(appDir, "files/home/.zcode/workspace/wsB").apply { mkdirs() }
        shared = File(tmp.root, "storage/emulated/0").apply { mkdirs() }
        downloadDir = File(shared, "Download").apply { mkdirs() }
        dcimDir = File(shared, "DCIM").apply { mkdirs() }

        File(wsA, "index.html").writeText("WS_A_SENTINEL_HTML")
        File(wsA, "app.css").writeText("body { color: red }")
        File(wsB, "secret.html").writeText("WS_B_PRIVATE_SECRET")
        File(downloadDir, "page.html").writeText("DOWNLOAD_SENTINEL_HTML")
        File(dcimDir, "photo.html").writeText("DCIM_SENTINEL_HTML")
        File(appDir, "shared_prefs/token.xml").apply { parentFile!!.mkdirs(); writeText("REAL_TOKEN_SECRET") }
    }

    private fun scope(
        mode: BrowserLocalScopeMode = BrowserLocalScopeMode.Downloads,
        workspace: String? = wsA.path,
        downloadAuth: Boolean = true,
        allowLocal: Boolean = true,
    ) = BrowserLocalScope(
        mode = mode,
        appDataDir = appDir.path,
        workspacePath = workspace,
        downloadPath = downloadDir.path,
        downloadAuthorized = downloadAuth,
        sharedStorageRoots = listOf(shared.path),
        allowLocalFiles = allowLocal,
    )

    /**
     * 模拟「打开 fd」的 opener：真实读沙箱文件（文件内容就是哨兵，若误放行测试能读到字节），
     * 并按 [realPathOverride] 模拟 `/proc/self/fd/N` readlink 返回值（null 表示用被请求文件 canonical）。
     */
    private class SandboxOpener(
        private val realPathOverride: ((String) -> String?)? = null,
        private val regularOverride: Boolean = true,
    ) : LocalFileOpener {
        var lastOpenedPath: String? = null
        var openCount: Int = 0
        var closedCount: Int = 0

        override fun open(canonicalPath: String): OpenedLocalFile? {
            openCount++
            lastOpenedPath = canonicalPath
            val file = File(canonicalPath)
            if (!file.isFile) return null
            val bytes = file.readBytes()
            val stream = object : ByteArrayInputStream(bytes) {
                override fun close() {
                    closedCount++
                    super.close()
                }
            }
            val fdReal = realPathOverride?.invoke(canonicalPath) ?: file.canonicalPath
            return OpenedLocalFile(stream, fdReal, regularOverride)
        }
    }

    // ── 1. 拦截器对 .invalid / file:// / 普通 http(s) 的非 null 语义 ──────────

    @Test
    fun `every local virtual host variant and file scheme returns non null refusal while ordinary http(s) passes through`() {
        setupSandbox()
        val s = scope()
        val policy = BrowserLocalScopePolicy(s)
        val mapper = BrowserVirtualOriginMap(s, policy)
        val opener = SandboxOpener()

        val unregisteredSubdomain = "ws-00000000000000000000000000000000.zcode-workspace.invalid"
        val multiLabel = "evil.sub.zcode-workspace.invalid"
        val bareDomain = "zcode-workspace.invalid"

        val mustBeNonNullRefusal = listOf(
            // 未注册 host（https 与非 https）
            WebRequestSpec("https", unregisteredSubdomain, "/index.html"),
            WebRequestSpec("https", multiLabel, "/x"),
            WebRequestSpec("https", bareDomain, "/x"),
            WebRequestSpec("https", "$unregisteredSubdomain.", "/index.html"), // FQDN 尾点也不能漏去真实 DNS
            WebRequestSpec("http", unregisteredSubdomain, "/index.html"),
            // 已注册 host 的 http 降级 / file / 错误端口 / userInfo
            WebRequestSpec("http", mapper.currentWorkspaceHost(), "/index.html"),
            WebRequestSpec("http", BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath), "/page.html"),
            WebRequestSpec("file", null, "/etc/hosts"),
            WebRequestSpec("file", "localhost", "/data/user/0/x/shared_prefs/token.xml"),
            WebRequestSpec("https", mapper.currentWorkspaceHost(), "/index.html", port = 8443),
            WebRequestSpec("https", mapper.currentWorkspaceHost(), "/index.html", hasUserInfo = true),
            // 注册 host 上的路径穿越、双编码、兄弟工作区路径名、App 私有目录名（根相对都锁在本工作区 origin，但 ../../ 残留拒绝）
            WebRequestSpec("https", mapper.currentWorkspaceHost(), "/../../shared_prefs/token.xml"),
            WebRequestSpec("https", mapper.currentWorkspaceHost(), "/%2e%2e/%2e%2e/shared_prefs/token.xml"),
            WebRequestSpec("https", mapper.currentWorkspaceHost(), "/%252e%252e/x"),
            WebRequestSpec("https", mapper.currentWorkspaceHost(), "//index.html"),
            // ServiceWorker 脚本注册请求在本地虚拟 host 上被禁
            WebRequestSpec("https", mapper.currentWorkspaceHost(), "/sw.js", isServiceWorkerScript = true),
        )
        for (spec in mustBeNonNullRefusal) {
            val plan = BrowserLocalWebDecider.decide(spec, policy, mapper, opener)
            assertTrue("spec=$spec 必须 Refuse 而不是 NetworkPassthrough/Serve，实际 $plan", plan is LocalWebResponsePlan.Refuse)
            val code = (plan as LocalWebResponsePlan.Refuse).statusCode
            assertTrue("拒绝状态码必须是 403 或 404：$code", code == 403 || code == 404)
        }
        // 未注册/降级拒绝绝不能打开任何本地文件。
        assertEquals(0, opener.openCount)

        // 普通 http/https（含 127.0.0.1、localhost、公网 https、带端口内网 http）全部 NetworkPassthrough（Android 返回 null）。
        val ordinary = listOf(
            WebRequestSpec("http", "127.0.0.1", "/app", port = 8080),
            WebRequestSpec("https", "127.0.0.1", "/", port = -1),
            WebRequestSpec("http", "localhost", "/vite", port = 5173),
            WebRequestSpec("https", "example.com", "/index.html", port = -1),
            WebRequestSpec("https", "192.168.1.50", "/nas", port = 9000),
        )
        for (spec in ordinary) {
            assertEquals(LocalWebResponsePlan.NetworkPassthrough, BrowserLocalWebDecider.decide(spec, policy, mapper, opener))
        }
    }

    // ── 2. 正常虚拟页面资源 + 响应头 + 越权根/cross-rootKind 拒绝 ────────────

    @Test
    fun `allowed workspace page and relative assets load through virtual origin with no-store headers`() {
        setupSandbox()
        val s = scope()
        val policy = BrowserLocalScopePolicy(s)
        val mapper = BrowserVirtualOriginMap(s, policy)
        val opener = SandboxOpener()

        val url = mapper.toVirtualUrl(File(wsA, "index.html").path)!!
        assertTrue(url.startsWith("https://ws-") && url.endsWith("/index.html"))
        assertEquals("https://${mapper.currentWorkspaceHost()}/index.html", url)
        val htmlSpec = specFromUrl(url)
        val htmlPlan = BrowserLocalWebDecider.decide(htmlSpec, policy, mapper, opener)
        assertTrue(htmlPlan is LocalWebResponsePlan.Serve)
        assertEquals("WS_A_SENTINEL_HTML", (htmlPlan as LocalWebResponsePlan.Serve).input.readBytes().toString(Charsets.UTF_8))
        assertEquals("text/html", htmlPlan.mimeType)

        val cssPlan = BrowserLocalWebDecider.decide(WebRequestSpec("https", mapper.currentWorkspaceHost(), "/app.css"), policy, mapper, opener)
        assertTrue(cssPlan is LocalWebResponsePlan.Serve)
        assertEquals("text/css", (cssPlan as LocalWebResponsePlan.Serve).mimeType)
        assertEquals("utf-8", cssPlan.encoding)

        // 响应头：Cache-Control: no-store、无 Set-Cookie、无 CORS 放行头；stripSetCookie 工具也验证剥离大小写变体。
        val headers = BrowserLocalWebDecider.responseHeaders()
        assertEquals("no-store", headers["Cache-Control"])
        assertFalse(headers.keys.any { it.equals("Set-Cookie", ignoreCase = true) })
        assertFalse(headers.keys.any { it.equals("Access-Control-Allow-Origin", ignoreCase = true) })
        val stripped = BrowserLocalWebDecider.stripSetCookie(mapOf("Set-Cookie" to "a=1", "set-cookie" to "b=2", "Cache-Control" to "no-store"))
        assertEquals(mapOf("Cache-Control" to "no-store"), stripped)
    }

    @Test
    fun `cross workspace and other root kind files cannot be served even with guessed hosts`() {
        setupSandbox()
        val s = scope(mode = BrowserLocalScopeMode.Storage, downloadAuth = true)
        val policy = BrowserLocalScopePolicy(s)
        val mapper = BrowserVirtualOriginMap(s, policy)
        val opener = SandboxOpener()

        val wsAHost = mapper.currentWorkspaceHost()!!
        // 直接猜 wsB 的 host：A 的 mapper 根本没注册它 -> Refuse(403) 且不打开文件。
        val wsBHost = BrowserVirtualOriginMap.workspaceHost(wsB.canonicalPath)
        assertFalse(mapper.isRegisteredVirtualHost(wsBHost))
        val crossWsPlan = BrowserLocalWebDecider.decide(WebRequestSpec("https", wsBHost, "/secret.html"), policy, mapper, opener)
        assertTrue(crossWsPlan is LocalWebResponsePlan.Refuse)
        assertEquals(0, opener.openCount)

        // 通过工作区内软链指向兄弟工作区 B：B 不在 policy 允许范围（App 私有非当前工作区）-> resolve 失败 Refuse。
        Files.createSymbolicLink(File(wsA, "link-to-b").toPath(), wsB.toPath())
        val viaLink = BrowserLocalWebDecider.decide(WebRequestSpec("https", wsAHost, "/link-to-b/secret.html"), policy, mapper, opener)
        assertTrue(viaLink is LocalWebResponsePlan.Refuse)
        assertEquals(0, opener.openCount)

        // 在 Storage 档从 Download 顶层目录的 sr- 绑定尝试读 Download 文件：rootKind 不一致（Download != SharedStorage）-> Refuse。
        val srDownloadHost = BrowserVirtualOriginMap.sharedStorageHost(downloadDir.canonicalPath)
        assertTrue(mapper.isRegisteredVirtualHost(srDownloadHost))
        val wrongKindPlan = BrowserLocalWebDecider.decide(WebRequestSpec("https", srDownloadHost, "/page.html"), policy, mapper, opener)
        assertTrue("sr- 绑定 kind=SharedStorage 不得服务 rootKind=Download 文件", wrongKindPlan is LocalWebResponsePlan.Refuse)
        // 而 dl- 绑定可以正常服务同一文件（有 Download 授权）。
        val dlHost = BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath)
        assertTrue(BrowserLocalWebDecider.decide(WebRequestSpec("https", dlHost, "/page.html"), policy, mapper, opener) is LocalWebResponsePlan.Serve)
    }

    // ── 3. 打开 fd 后 readlink 复核真实 inode（换链 TOCTOU 反例）────────────

    @Test
    fun `post-open readlink re-check denies swapped symlink target and closes fd without serving bytes`() {
        setupSandbox()
        val s = scope()
        val policy = BrowserLocalScopePolicy(s)
        val mapper = BrowserVirtualOriginMap(s, policy)
        val host = mapper.currentWorkspaceHost()!!
        val legitFile = File(wsA, "index.html")

        // 模拟：resolve 时路径在 wsA 内合法，open 之后 /proc/self/fd/N 的真实路径却变成了 shared_prefs（扫描后被换链/挂载换 inode），
        // 流内容就是秘密文件字节：必须拦截并关闭流，绝不把流交给响应。
        val evilContent = "REAL_TOKEN_SECRET".toByteArray()
        var closeCalled = false
        val trackedStream = object : ByteArrayInputStream(evilContent) {
            override fun close() {
                closeCalled = true
                super.close()
            }
        }
        val swappingOpener = object : LocalFileOpener {
            override fun open(canonicalPath: String): OpenedLocalFile =
                OpenedLocalFile(trackedStream, File(appDir, "shared_prefs/token.xml").canonicalPath, true)
        }
        val plan = BrowserLocalWebDecider.decide(WebRequestSpec("https", host, "/index.html"), policy, mapper, swappingOpener)
        assertTrue("fd 实际指向受保护文件时即使前置路径合法也必须拒绝", plan is LocalWebResponsePlan.Refuse)
        assertEquals(403, (plan as LocalWebResponsePlan.Refuse).statusCode)
        assertTrue("拒绝时必须关闭已打开的 fd 流，不能泄露哨兵字节", closeCalled)
        assertTrue(trackedStream.available() == evilContent.size) // close 未消费/未交出字节

        // 再测：fd 真实路径指向 Download 文件（在全局 policy 下允许，但 binding 是 Workspace）-> rootKind/根包含不符仍拒绝！
        val crossBindingStream = ByteArrayInputStream("DOWNLOAD_SENTINEL_HTML".toByteArray())
        val crossFdOpener = object : LocalFileOpener {
            override fun open(canonicalPath: String): OpenedLocalFile =
                OpenedLocalFile(crossBindingStream, File(downloadDir, "page.html").canonicalPath, true)
        }
        val crossPlan = BrowserLocalWebDecider.decide(WebRequestSpec("https", host, "/index.html"), policy, mapper, crossFdOpener)
        assertTrue("fd 落点属于别的 rootKind/根（即便全局 policy 允许）也不能挂到 ws origin 下", crossPlan is LocalWebResponsePlan.Refuse)

        // fd 路径非普通文件 / 已删除文件标记 / readlink 失败：全部拒绝。
        for (overridePath in listOf<String?>(null, "${wsA.canonicalPath}/index.html (deleted)", "")) {
            val badFdOpener = object : LocalFileOpener {
                override fun open(canonicalPath: String): OpenedLocalFile =
                    OpenedLocalFile(ByteArrayInputStream(byteArrayOf(1, 2, 3)), overridePath, true)
            }
            assertTrue(BrowserLocalWebDecider.decide(WebRequestSpec("https", host, "/index.html"), policy, mapper, badFdOpener) is LocalWebResponsePlan.Refuse)
        }
        val fifoOpener = object : LocalFileOpener {
            override fun open(canonicalPath: String): OpenedLocalFile =
                OpenedLocalFile(ByteArrayInputStream(byteArrayOf(1)), File(wsA, "index.html").canonicalPath, false)
        }
        assertTrue(BrowserLocalWebDecider.decide(WebRequestSpec("https", host, "/index.html"), policy, mapper, fifoOpener) is LocalWebResponsePlan.Refuse)
    }

    // ── 4. Download 授权撤销与 meta refresh/iframe/fetch 类虚拟 URL 请求 ─────

    @Test
    fun `revoking Download auth makes subsequent resource requests fail closed with non-null refusal`() {
        setupSandbox()
        val fullScope = scope(mode = BrowserLocalScopeMode.Downloads, downloadAuth = true)
        val fullPolicy = BrowserLocalScopePolicy(fullScope)
        val fullMapper = BrowserVirtualOriginMap(fullScope, fullPolicy)
        val opener = SandboxOpener()

        val dlUrl = fullMapper.toVirtualUrl(File(downloadDir, "page.html").path)!!
        val dlSpec = specFromUrl(dlUrl)
        // 授权时正常服务。
        assertTrue(BrowserLocalWebDecider.decide(dlSpec, fullPolicy, fullMapper, opener) is LocalWebResponsePlan.Serve)

        // 撤销授权后（拦截器每次用新 scope）：同一旧 URL 请求 Refuse(403) 非 null，且不再打开文件。
        val openBefore = opener.openCount
        val revokedScope = scope(mode = BrowserLocalScopeMode.Downloads, downloadAuth = false)
        val revokedPolicy = BrowserLocalScopePolicy(revokedScope)
        val revokedMapper = BrowserVirtualOriginMap(revokedScope, revokedPolicy)
        val afterRevoke = BrowserLocalWebDecider.decide(dlSpec, revokedPolicy, revokedMapper, opener)
        assertEquals(LocalWebResponsePlan.Refuse(403), afterRevoke)
        assertEquals(openBefore, opener.openCount)

        // 页面内 iframe / fetch / meta refresh 形式的 http 降级或未注册虚拟 host 请求也都是非 null 拒绝。
        assertTrue(BrowserLocalWebDecider.decide(dlSpec.copy(scheme = "http"), revokedPolicy, revokedMapper, opener) is LocalWebResponsePlan.Refuse)
        assertTrue(BrowserLocalWebDecider.decide(WebRequestSpec("file", null, "/${downloadDir.canonicalPath.trimStart('/')}/page.html"), revokedPolicy, revokedMapper, opener) is LocalWebResponsePlan.Refuse)
    }

    // ── 5. file:// 与裸路径 toVirtualUrl 转换与 ServiceWorker 拦截判定 ───────

    @Test
    fun `file urls and bare paths convert via toVirtualUrl or fail explicitly and SW intercept matches`() {
        setupSandbox()
        val mapper = BrowserVirtualOriginMap(scope())
        val goodBare = mapper.toVirtualUrlFromInput(File(wsA, "index.html").path)
        assertNotNull(goodBare)
        assertEquals(File(wsA, "index.html").canonicalPath, mapper.resolveVirtualUrl(goodBare))

        val fileUri = "file://" + File(wsA, "index.html").path
        assertEquals(goodBare, mapper.toVirtualUrlFromInput(fileUri))
        assertEquals(goodBare, mapper.toVirtualUrlFromInput("FILE://localhost" + File(wsA, "index.html").path))

        // 失败明确为 null：越界工作区、App 私有秘密、非本机 authority、空串、NUL、相对裸文件名（不支持的裸入口）。
        for (bad in listOf(
            File(wsB, "secret.html").path,
            "file://${File(wsB, "secret.html").path}",
            File(appDir, "shared_prefs/token.xml").path,
            "file://evil-host/etc/passwd",
            "", "   ", "/proc/version", null,
        )) {
            assertNull("expected null for $bad", mapper.toVirtualUrlFromInput(bad))
        }

        // ServiceWorker 层判定：本地域 / file 返回 403 非 null，普通 http/https 返回 null 保持原样。
        assertEquals(403, BrowserLocalWebDecider.decideServiceWorkerInterceptStatus(WebRequestSpec("https", mapper.currentWorkspaceHost(), "/sw.js")))
        assertEquals(403, BrowserLocalWebDecider.decideServiceWorkerInterceptStatus(WebRequestSpec("https", "unknown.zcode-workspace.invalid", "/")))
        assertEquals(403, BrowserLocalWebDecider.decideServiceWorkerInterceptStatus(WebRequestSpec("file", null, "/etc")))
        assertNull(BrowserLocalWebDecider.decideServiceWorkerInterceptStatus(WebRequestSpec("https", "example.com", "/sw.js")))
        assertNull(BrowserLocalWebDecider.decideServiceWorkerInterceptStatus(WebRequestSpec("http", "127.0.0.1", "/sw.js", port = 8080)))

        // 历史/地址栏本地页面 URL 分类（back/forward/reload/pushState 检查用）：
        assertTrue(BrowserLocalWebDecider.isLocalPageUrlString("https://${mapper.currentWorkspaceHost()}/index.html"))
        assertTrue(BrowserLocalWebDecider.isLocalPageUrlString("https://unregistered.zcode-workspace.invalid/a"))
        assertTrue(BrowserLocalWebDecider.isLocalPageUrlString("file:///sdcard/a.html"))
        assertFalse(BrowserLocalWebDecider.isLocalPageUrlString("https://example.com/"))
        assertFalse(BrowserLocalWebDecider.isLocalPageUrlString("http://127.0.0.1:8080/"))
        assertFalse(BrowserLocalWebDecider.isLocalPageUrlString("https://notzcode-workspace.invalid/"))
        assertFalse(BrowserLocalWebDecider.isLocalPageUrlString("about:blank"))
    }

    private fun specFromUrl(url: String): WebRequestSpec {
        val uri = java.net.URI(url)
        return WebRequestSpec(uri.scheme, uri.host, uri.rawPath, uri.port, uri.rawUserInfo != null)
    }

    @Test
    fun `mapper empty or disabled binding never registers hosts and all virtual requests refuse`() {
        setupSandbox()
        val s = scope(allowLocal = false)
        val policy = BrowserLocalScopePolicy(s)
        val mapper = BrowserVirtualOriginMap(s, policy)
        assertNull(mapper.currentWorkspaceHost())
        assertFalse(mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.workspaceHost(wsA.canonicalPath)))
        val knownHost = BrowserVirtualOriginMap.workspaceHost(wsA.canonicalPath)
        assertTrue(BrowserLocalWebDecider.decide(WebRequestSpec("https", knownHost, "/index.html"), policy, mapper, SandboxOpener()) is LocalWebResponsePlan.Refuse)
        // 普通 http 仍 NetworkPassthrough（不匹配本地时只放行普通 http/https）。
        assertEquals(LocalWebResponsePlan.NetworkPassthrough,
            BrowserLocalWebDecider.decide(WebRequestSpec("http", "127.0.0.1", "/", port = 3000), policy, mapper, SandboxOpener()))
    }
}
