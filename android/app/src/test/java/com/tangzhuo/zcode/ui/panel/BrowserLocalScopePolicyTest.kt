package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.URI
import java.nio.file.Files

/**
 * [BrowserLocalScopePolicy] / [BrowserVirtualOriginMap] 的纯 JVM 测试。
 * 只在 TemporaryFolder 沙箱里造合成目录、合成文件和软链；不读任何真实凭据/项目文件，不打开 WebView，不联网。
 */
class BrowserLocalScopePolicyTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private lateinit var dataDir: File
    private lateinit var sharedStorage: File
    private lateinit var downloadDir: File
    private lateinit var dcimDir: File
    private lateinit var wsA: File
    private lateinit var wsB: File
    private lateinit var wsEvil: File
    private lateinit var externalProject: File

    @Before
    fun setUp() {
        dataDir = tmp.newFolder("app-private")
        sharedStorage = File(tmp.root, "storage/emulated/0").apply { mkdirs() }
        downloadDir = File(sharedStorage, "Download").apply { mkdirs() }
        dcimDir = File(sharedStorage, "DCIM").apply { mkdirs() }
        wsA = File(dataDir, "files/home/.zcode/workspace/wsA").apply { mkdirs() }
        wsB = File(dataDir, "files/home/.zcode/workspace/wsB").apply { mkdirs() }
        wsEvil = File(dataDir, "files/home/.zcode/workspace/wsA-evil").apply { mkdirs() }

        // App 私有与秘密/受保护哨兵（全部为合成文件）。
        synth(dataDir, "shared_prefs/session.xml")
        synth(dataDir, "databases/tasks.db")
        synth(dataDir, "files/run/private/engine-status.json")
        synth(dataDir, "files/run/guard-rules.json")
        synth(dataDir, "files/vault/vault.json")
        synth(dataDir, "files/home/.zcode/v2/credential-secret")
        synth(dataDir, "files/engine/main.mjs")
        synth(dataDir, "files/bin/bash")
        synth(dataDir, "files/cli-home/pip.conf")
        synth(dataDir, "files/adbw/key")
        synth(dataDir, "files/certs/ca.pem")
        synth(dataDir, "files/signing/debug.keystore")
        synth(dataDir, "lib/libnode.so")
        synth(dataDir, "cache/tmp/page.html")
        synth(dataDir, "files/ordinary.txt")
        synth(dataDir, "files/home/.git-credentials")
        synth(dataDir, "files/home/.zcode/git-credentials.json")
        synth(dataDir, "files/home/.zcode/cli/config.json")

        // 工作区 A / 其它工作区 B / 前缀相似目录。
        synth(wsA, "index.html")
        synth(wsA, "style.css")
        synth(wsA, "site/page.html")
        synth(wsA, "site/css/app.css")
        synth(wsA, "site/js/app.js")
        synth(wsA, "site/img/logo.png")
        synth(wsA, "shared/common.css")
        synth(wsA, "空间/图 1.png")
        synth(wsA, "100%.txt")
        synth(wsA, "100%2e.txt")
        synth(wsB, "other.html")
        synth(wsEvil, "evil.html")

        // Download 与共享外部存储其它目录。
        synth(downloadDir, "page.html")
        synth(downloadDir, "dl.css")
        synth(downloadDir, "sub/nested.html")
        synth(dcimDir, "a.html")

        // App 私有目录之外的外部项目（位于共享存储的子目录，不是 sharedStorage 根，也不是 Download 根）。
        externalProject = File(sharedStorage, "projects/ext-proj").apply { mkdirs() }
        synth(externalProject, "index.html")
        synth(externalProject, "css/app.css")
    }

    private fun synth(parent: File, relative: String): File =
        File(parent, relative).apply {
            parentFile?.mkdirs()
            writeText("synthetic:$relative")
        }

    private fun symlink(link: File, target: File) {
        link.parentFile?.mkdirs()
        Files.createSymbolicLink(link.toPath(), target.absoluteFile.toPath())
    }

    private fun scope(
        mode: BrowserLocalScopeMode = BrowserLocalScopeMode.Downloads,
        workspace: String? = wsA.path,
        downloadAuth: Boolean = true,
        sharedRoots: List<String> = listOf(sharedStorage.path),
        extraPrivate: List<String> = emptyList(),
        appDir: String = dataDir.path,
        downloadPath: String = downloadDir.path,
    ) = BrowserLocalScope(
        mode = mode,
        appDataDir = appDir,
        workspacePath = workspace,
        downloadPath = downloadPath,
        downloadAuthorized = downloadAuth,
        sharedStorageRoots = sharedRoots,
        extraAppPrivateRoots = extraPrivate,
    )

    private fun assertDeniedEverywhere(path: String?) {
        for (mode in BrowserLocalScopeMode.entries) {
            for (auth in listOf(false, true)) {
                val policy = BrowserLocalScopePolicy(scope(mode = mode, downloadAuth = auth))
                val mapper = BrowserVirtualOriginMap(scope(mode = mode, downloadAuth = auth), policy)
                assertFalse("expected denied ($mode, auth=$auth): $path", policy.isAllowed(path))
                assertNull("expected toVirtualUrl null ($mode, auth=$auth): $path", mapper.toVirtualUrl(path))
            }
        }
    }

    // ── canonicalPath / 路径段边界纯函数 ──────────────────────────────────

    @Test
    fun `canonicalPath rejects empty null NUL and relative paths and resolves dot segments and symlinks`() {
        assertNull(LocalPathRules.canonicalPath(null))
        assertNull(LocalPathRules.canonicalPath(""))
        assertNull(LocalPathRules.canonicalPath("relative/a.html"))
        assertNull(LocalPathRules.canonicalPath("   "))
        assertNull(LocalPathRules.canonicalPath("${wsA.path}/a\u0000b.html"))

        assertEquals(File(wsA, "index.html").canonicalPath, LocalPathRules.canonicalPath("${wsA.path}/./site/../index.html"))
        assertEquals(File(wsA, "index.html").canonicalPath, LocalPathRules.canonicalPath(File(wsA, "index.html").path))
        assertEquals(File(wsA, "site").canonicalPath, LocalPathRules.canonicalPath("${wsA.path}/site/"))
        assertEquals(dataDir.canonicalPath, LocalPathRules.canonicalPath("${dataDir.path}/"))

        symlink(File(wsA, "dir-alias"), File(wsA, "site"))
        assertEquals(File(wsA, "site/css/app.css").canonicalPath, LocalPathRules.canonicalPath("${wsA.path}/dir-alias/css/app.css"))
    }

    @Test
    fun `segment boundary check rejects root-evil and handles root slash`() {
        assertTrue(LocalPathRules.isWithinRoot("/storage/emulated/0/ws", "/storage/emulated/0/ws"))
        assertTrue(LocalPathRules.isWithinRoot("/storage/emulated/0/ws/a/b.css", "/storage/emulated/0/ws"))
        assertFalse(LocalPathRules.isWithinRoot("/storage/emulated/0/ws-evil/a.html", "/storage/emulated/0/ws"))
        assertTrue(LocalPathRules.isWithinRoot("/storage/emulated/0", "/storage/emulated/0/"))
        assertFalse(LocalPathRules.isWithinRoot("/storage/emulated/0-evil", "/storage/emulated/0/"))
        assertFalse(LocalPathRules.isWithinRoot("/data/data/com.example.evil/x", "/data/data/com.example"))
        assertTrue(LocalPathRules.isWithinRoot("/anything/here", "/"))
        assertFalse(LocalPathRules.isWithinRoot("", "/ws"))
        assertFalse(LocalPathRules.isWithinRoot("/ws/a", ""))

        // 直接子项判断：仅恰好一层子项为 true。
        assertTrue(LocalPathRules.isDirectChildOf("/container/wsA", "/container"))
        assertTrue(LocalPathRules.isDirectChildOf("/container/wsA", "/container/"))
        assertFalse(LocalPathRules.isDirectChildOf("/container", "/container"))
        assertFalse(LocalPathRules.isDirectChildOf("/container/wsA/site", "/container"))
        assertFalse(LocalPathRules.isDirectChildOf("/container-evil/wsA", "/container"))
        assertTrue(LocalPathRules.isDirectChildOf("/wsA", "/"))
        assertFalse(LocalPathRules.isDirectChildOf("/a/b", "/"))
    }

    // ── Downloads 档范围 ─────────────────────────────────────────────────

    @Test
    fun `Downloads scope allows only current workspace and authorized Download`() {
        val policy = BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Downloads, downloadAuth = true))
        assertEquals(LocalAccessDecision.Allowed(File(wsA, "index.html").canonicalPath, LocalFileRootKind.Workspace), policy.evaluate(wsA.path + "/index.html"))
        assertEquals(LocalFileRootKind.Download, (policy.evaluate(File(downloadDir, "page.html").path) as LocalAccessDecision.Allowed).rootKind)
        assertTrue(policy.isAllowed(wsA.path))

        // 未授权 Download（没有「所有文件访问」权限）拒绝。
        val noAuth = BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Downloads, downloadAuth = false))
        assertFalse(noAuth.isAllowed(File(downloadDir, "page.html").path))

        // 共享外部存储其它目录（DCIM 等）、App 私有根、files 根、cache 都不在 Downloads 档范围内。
        assertFalse(policy.isAllowed(File(dcimDir, "a.html").path))
        assertFalse(policy.isAllowed(dataDir.path))
        assertFalse(policy.isAllowed(File(dataDir, "files/ordinary.txt").path))
        assertFalse(policy.isAllowed(File(dataDir, "cache/tmp/page.html").path))

        // 空路径 / 其它目录直接拒绝。
        assertFalse(policy.isAllowed(""))
        assertFalse(policy.isAllowed(null))
        assertFalse(policy.isAllowed("/data/local/tmp/a.html"))
    }

    @Test
    fun `empty or null workspace never falls back to cwd or widens scope`() {
        for (ws in listOf(null, "")) {
            val policy = BrowserLocalScopePolicy(scope(workspace = ws))
            assertNull(policy.canonicalWorkspace)
            assertFalse(policy.isAllowed(File(wsA, "index.html").path))
            assertFalse(policy.isAllowed(dataDir.path))
            // 仍可按规则使用授权 Download，但不放开 App 私有。
            assertTrue(policy.isAllowed(File(downloadDir, "page.html").path))
            assertFalse(policy.isAllowed(File(dataDir, "files/ordinary.txt").path))
        }
        val cwd = System.getProperty("user.dir") ?: "."
        val cwdCanonical = File(cwd).canonicalPath
        val policy = BrowserLocalScopePolicy(scope(workspace = ""))
        assertFalse(policy.isAllowed(cwdCanonical))
        assertFalse(policy.isAllowed("$cwdCanonical/any-file.html"))
    }

    @Test
    fun `other workspaces root-evil and dot-dot escapes are denied`() {
        val policy = BrowserLocalScopePolicy(scope())
        assertFalse(policy.isAllowed(File(wsB, "other.html").path))
        assertFalse(policy.isAllowed(File(wsEvil, "evil.html").path))
        assertFalse(policy.isAllowed("${wsA.path}/../wsB/other.html"))
        assertFalse(policy.isAllowed("${wsA.path}/site/../../wsB/other.html"))
        assertFalse(policy.isAllowed("${wsA.path}/../../../shared_prefs/session.xml"))
        assertFalse(policy.isAllowed("${wsA.path}-evil/evil.html"))
        assertFalse(policy.isAllowed(File(dataDir, "files/vault-evil/x.html").path))

        val mapper = BrowserVirtualOriginMap(scope(), policy)
        assertNull(mapper.toVirtualUrl(File(wsB, "other.html").path))
        assertNull(mapper.toVirtualUrl(File(wsEvil, "evil.html").path))
        assertNull(mapper.toVirtualUrl("${wsA.path}/../wsB/other.html"))
    }

    // ── 软链逃逸 ─────────────────────────────────────────────────────────

    @Test
    fun `symlink escapes to private protected other workspace or outside are denied`() {
        symlink(File(wsA, "to-files"), File(dataDir, "files"))
        symlink(File(wsA, "to-prefs"), File(dataDir, "shared_prefs"))
        symlink(File(wsA, "to-wsB"), wsB)
        symlink(File(wsA, "direct-secret.xml"), File(dataDir, "shared_prefs/session.xml"))
        // 相对软链目标带 ..：从 wsA 上四级到 files，再进 vault。
        Files.createSymbolicLink(File(wsA, "rel-vault").toPath(), java.nio.file.Paths.get("../../../../vault"))

        val policy = BrowserLocalScopePolicy(scope())
        assertFalse(policy.isAllowed(File(wsA, "to-files/run/private/engine-status.json").path))
        assertFalse(policy.isAllowed(File(wsA, "to-files/vault/vault.json").path))
        assertFalse(policy.isAllowed(File(wsA, "to-files/home/.zcode/v2/credential-secret").path))
        assertFalse(policy.isAllowed(File(wsA, "to-prefs/session.xml").path))
        assertFalse(policy.isAllowed(File(wsA, "to-wsB/other.html").path))
        assertFalse(policy.isAllowed(File(wsA, "direct-secret.xml").path))
        assertFalse(policy.isAllowed(File(wsA, "rel-vault/vault.json").path))

        // file-guard 记录的 l/../ 形态：软链进 files/sub，再用 .. 退到 files/run/private。
        val subDir = File(dataDir, "files/subdir").apply { mkdirs() }
        symlink(File(wsA, "l"), subDir)
        assertFalse(policy.isAllowed("${wsA.path}/l/../run/private/engine-status.json"))
        assertFalse(policy.isAllowed("${wsA.path}/l/../../shared_prefs/session.xml"))

        // 指向外部非 App 私有普通目录也不因软链而放行。
        val outsideDir = tmp.newFolder("outside-target")
        synth(outsideDir, "secret.html")
        symlink(File(wsA, "to-outside"), outsideDir)
        assertFalse(policy.isAllowed(File(wsA, "to-outside/secret.html").path))
    }

    @Test
    fun `internal symlink allowed and cross-binding symlink uses real owner origin not current origin`() {
        symlink(File(wsA, "assets-alias"), File(wsA, "site"))
        val policy = BrowserLocalScopePolicy(scope())
        assertTrue(policy.isAllowed(File(wsA, "assets-alias/css/app.css").path))
        val mapper = BrowserVirtualOriginMap(scope(), policy)

        // 工作区内软链指向工作区内部：同一 ws host 正常服务。
        val internalUrl = mapper.toVirtualUrl(File(wsA, "assets-alias/css/app.css").path)!!
        assertEquals(File(wsA, "site/css/app.css").canonicalPath, mapper.resolveVirtualUrl(internalUrl))
        assertEquals(File(wsA, "site/css/app.css").canonicalPath, mapper.resolveVirtualUrl("https://${mapper.currentWorkspaceHost()}/assets-alias/css/app.css"))

        // 工作区内软链指向授权 Download：策略层允许目标，但 ws host 不越根服务，URL 生成改用 Download host。
        symlink(File(wsA, "dl-link"), downloadDir)
        assertTrue(policy.isAllowed(File(wsA, "dl-link/page.html").path))
        val viaWsHost = "https://${mapper.currentWorkspaceHost()}/dl-link/page.html"
        assertNull("cross-root symlink must not be served under workspace origin", mapper.resolveVirtualUrl(viaWsHost))

        val canonicalUrl = mapper.toVirtualUrl(File(wsA, "dl-link/page.html").path)!!
        assertEquals(BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath), URI(canonicalUrl).host)
        assertEquals(File(downloadDir, "page.html").canonicalPath, mapper.resolveVirtualUrl(canonicalUrl))

        // 反向：Download 里软链指向工作区文件，dl host 也不越根服务，URL 生成改用工作区 host。
        symlink(File(downloadDir, "ws-link"), wsA)
        assertNull(mapper.resolveVirtualParts("https", BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath), "/ws-link/index.html"))
        val wsUrl = mapper.toVirtualUrl(File(downloadDir, "ws-link/index.html").path)!!
        assertEquals(mapper.currentWorkspaceHost(), URI(wsUrl).host)
        assertEquals(File(wsA, "index.html").canonicalPath, mapper.resolveVirtualUrl(wsUrl))
    }

    @Test
    fun `nonexistent leaf under symlinked parent still resolves to outside and is denied`() {
        val outsideDir = tmp.newFolder("existing-outside-dir")
        symlink(File(wsA, "dangling-parent"), outsideDir)
        val candidate = File(wsA, "dangling-parent/not-created-yet.html").path
        assertEquals(File(outsideDir, "not-created-yet.html").canonicalPath, LocalPathRules.canonicalPath(candidate))
        assertFalse(BrowserLocalScopePolicy(scope()).isAllowed(candidate))
    }

    // ── 秘密/受保护目录永久拒绝 ──────────────────────────────────────────

    @Test
    fun `named secret and protected subtrees permanently denied including v2 credentials`() {
        val named = listOf(
            "shared_prefs/session.xml",
            "databases/tasks.db",
            "files/run/private/engine-status.json",
            "files/run",
            "files/run/guard-rules.json",
            "files/vault/vault.json",
            "files/vault",
            "files/home/.zcode/v2/credential-secret",
            "files/home/.zcode/v2",
            "files/engine/main.mjs",
            "files/bin/bash",
            "files/cli-home/pip.conf",
            "files/adbw/key",
            "files/certs/ca.pem",
            "files/signing/debug.keystore",
            "lib/libnode.so",
            "files/home/.git-credentials",
            "files/home/.zcode/git-credentials.json",
            "files/home/.zcode/cli/config.json",
        )
        for (rel in named) {
            assertDeniedEverywhere(File(dataDir, rel).path)
            // 根自身、尾部斜杠、带 . / .. 变体也拒绝。
            assertDeniedEverywhere(File(dataDir, "$rel/.").path)
        }
    }

    @Test
    fun `every declared permanent protected relative root is denied in both modes`() {
        val protectedList = BrowserLocalScopePolicy.PERMANENT_PROTECTED_RELATIVE_ROOTS
        assertEquals(28, protectedList.size)
        // SECRET_ROOTS 八项都在永久名单里，且包含 files/home/.zcode/v2 与三个 git/MCP 凭据文件。
        val secretRoots = listOf("shared_prefs", "databases", "files/adbw", "files/signing", "files/certs", "files/cli-home", "files/run/private", "files/vault")
        assertTrue(protectedList.containsAll(secretRoots))
        for (extra in listOf(
            "files/home/.zcode/v2",
            "files/home/.git-credentials",
            "files/home/.zcode/git-credentials.json",
            "files/home/.zcode/cli/config.json",
        )) {
            assertTrue("$extra must be in permanent protected list", extra in protectedList)
        }

        for (rel in protectedList) {
            val probe = File(dataDir, "$rel/synthetic-probe.bin")
            assertDeniedEverywhere(probe.path)
            assertDeniedEverywhere(File(dataDir, rel).path)
        }
    }

    @Test
    fun `git and mcp credential files denied via symlinks and even before file exists on disk`() {
        val relTargets = listOf(
            "files/home/.git-credentials",
            "files/home/.zcode/git-credentials.json",
            "files/home/.zcode/cli/config.json",
        )
        val policy = BrowserLocalScopePolicy(scope())
        val mapper = BrowserVirtualOriginMap(scope(), policy)
        val wsHost = mapper.currentWorkspaceHost()!!
        for ((i, rel) in relTargets.withIndex()) {
            val target = File(dataDir, rel)
            val linkName = "cred-link-$i"
            symlink(File(wsA, linkName), target)
            assertFalse(policy.isAllowed(File(wsA, linkName).path))
            assertNull(mapper.toVirtualUrl(File(wsA, linkName).path))
            assertNull("symlink on ws host must not serve credential file", mapper.resolveVirtualUrl("https://$wsHost/$linkName"))
        }

        // git-credentials.json 在策略构造时磁盘上还不存在：canonical 路径段匹配仍预先拒绝；之后写入该文件也拒绝。
        val freshAppDir = tmp.newFolder("fresh-app-private")
        val futureCred = File(freshAppDir, "files/home/.zcode/git-credentials.json")
        assertFalse(futureCred.exists())
        val freshPolicy = BrowserLocalScopePolicy(scope(appDir = freshAppDir.path, workspace = null))
        assertFalse(freshPolicy.isAllowed(futureCred.path))
        synth(freshAppDir, "files/home/.zcode/git-credentials.json")
        assertTrue(futureCred.isFile)
        assertFalse(freshPolicy.isAllowed(futureCred.path))
        for (mode in BrowserLocalScopeMode.entries) {
            for (auth in listOf(false, true)) {
                val p = BrowserLocalScopePolicy(scope(mode = mode, appDir = freshAppDir.path, workspace = null, downloadAuth = auth))
                assertFalse(p.isAllowed(futureCred.path))
            }
        }
    }

    @Test
    fun `protected roots stay denied when workspace or download overlaps them`() {
        // 工作区被错误/恶意配成受保护目录：canonicalWorkspace 直接无效为 null，受保护内容仍拒绝。
        val vaultAsWorkspace = BrowserLocalScopePolicy(scope(workspace = File(dataDir, "files/vault").path))
        assertNull(vaultAsWorkspace.canonicalWorkspace)
        assertFalse(vaultAsWorkspace.isAllowed(File(dataDir, "files/vault/vault.json").path))

        // 审查修正：dataDir、.zcode 不能当工作区——无工作区（canonicalWorkspace == null），普通私有文件也不放行。
        val dataDirAsWorkspace = BrowserLocalScopePolicy(scope(workspace = dataDir.path))
        assertNull(dataDirAsWorkspace.canonicalWorkspace)
        assertFalse(dataDirAsWorkspace.isAllowed(File(dataDir, "shared_prefs/session.xml").path))
        assertFalse(dataDirAsWorkspace.isAllowed(File(dataDir, "files/home/.zcode/v2/credential-secret").path))
        assertFalse(dataDirAsWorkspace.isAllowed(File(dataDir, "files/ordinary.txt").path))
        assertFalse(dataDirAsWorkspace.isAllowed(File(wsA, "index.html").path))

        val zcodeDirAsWorkspace = BrowserLocalScopePolicy(scope(workspace = File(dataDir, "files/home/.zcode").path))
        assertNull(zcodeDirAsWorkspace.canonicalWorkspace)
        assertFalse(zcodeDirAsWorkspace.isAllowed(File(dataDir, "files/home/.zcode/v2/credential-secret").path))
        assertFalse(zcodeDirAsWorkspace.isAllowed(File(dataDir, "files/home/.zcode/cli/config.json").path))
        assertFalse(zcodeDirAsWorkspace.isAllowed(File(dataDir, "files/ordinary.txt").path))
        assertFalse(zcodeDirAsWorkspace.isAllowed(File(wsA, "index.html").path))

        // 模拟「Download 指向受保护目录」的异常配置：App 私有优先拒绝，不能被 downloadAuthorized 覆盖。
        val weirdScope = BrowserLocalScope(
            mode = BrowserLocalScopeMode.Downloads,
            appDataDir = dataDir.path,
            workspacePath = wsA.path,
            downloadPath = File(dataDir, "files/vault").path,
            downloadAuthorized = true,
        )
        assertFalse(BrowserLocalScopePolicy(weirdScope).isAllowed(File(dataDir, "files/vault/vault.json").path))
    }

    @Test
    fun `workspace root allowlist accepts direct internal child and safe external project`() {
        // App 内：workspace 容器的直接真实子目录（wsA、default）合法。
        val wsDefault = File(dataDir, "files/home/.zcode/workspace/default").apply { mkdirs() }
        synth(wsDefault, "index.html")
        for (ws in listOf(wsA, wsDefault)) {
            val policy = BrowserLocalScopePolicy(scope(workspace = ws.path))
            assertEquals(ws.canonicalPath, policy.canonicalWorkspace)
            assertTrue(policy.isAllowed(File(ws, "index.html").path))
        }

        // 外部项目：App 私有目录之外、非 Download/sharedStorage 根本身的子目录，两档都可作当前工作区。
        for (mode in BrowserLocalScopeMode.entries) {
            val s = scope(mode = mode, workspace = externalProject.path)
            val policy = BrowserLocalScopePolicy(s)
            assertEquals(externalProject.canonicalPath, policy.canonicalWorkspace)
            assertTrue(policy.isAllowed(File(externalProject, "index.html").path))
            // App 私有内建其它工作区仍拒绝。
            assertFalse(policy.isAllowed(File(wsB, "other.html").path))

            val mapper = BrowserVirtualOriginMap(s, policy)
            assertEquals(BrowserVirtualOriginMap.workspaceHost(externalProject.canonicalPath), mapper.currentWorkspaceHost())
            val htmlUrl = mapper.toVirtualUrl(File(externalProject, "index.html").path)!!
            assertEquals(BrowserVirtualOriginMap.workspaceHost(externalProject.canonicalPath), URI(htmlUrl).host)
            assertEquals(File(externalProject, "css/app.css").canonicalPath, mapper.resolveVirtualUrl(URI(htmlUrl).resolve("css/app.css").toString()))
        }

        // canonical 语义：软链名在容器里，但 canonical 目标是真实目录——按真实 canonical 目标判定（指向 wsA 或外部项目）。
        symlink(File(dataDir, "files/home/.zcode/workspace/alias-wsA"), wsA)
        assertEquals(wsA.canonicalPath, BrowserLocalScopePolicy(scope(workspace = File(dataDir, "files/home/.zcode/workspace/alias-wsA").path)).canonicalWorkspace)
        symlink(File(dataDir, "files/home/.zcode/workspace/alias-ext"), externalProject)
        assertEquals(externalProject.canonicalPath, BrowserLocalScopePolicy(scope(workspace = File(dataDir, "files/home/.zcode/workspace/alias-ext").path)).canonicalWorkspace)
    }

    @Test
    fun `workspace root allowlist rejects slash dataDir zcode container nested Download and shared roots`() {
        val wsContainer = File(dataDir, "files/home/.zcode/workspace")
        val missingDir = File(wsContainer, "not-created-ws").path
        val plainFile = synth(wsContainer, "regular-file").path
        symlink(File(wsContainer, "escape-to-datadir"), dataDir)
        symlink(File(wsContainer, "escape-to-zcode"), File(dataDir, "files/home/.zcode"))

        val rejectedCandidates = listOf(
            "/" to "filesystem root",
            dataDir.path to "appDataDir",
            File(dataDir, "files").path to "files root",
            File(dataDir, "files/home").path to "files/home",
            File(dataDir, "files/home/.zcode").path to "files/home/.zcode",
            wsContainer.path to "workspace parent container itself",
            File(wsA, "site").path to "grandchild subdir inside wsA, not direct child of container",
            downloadDir.path to "Download root itself",
            sharedStorage.path to "sharedStorageRoots root itself",
            tmp.root.path to "ancestor of appDataDir",
            missingDir to "nonexistent child of container",
            plainFile to "regular file instead of directory",
            File(dataDir, "files/vault").path to "protected directory",
            File(wsContainer, "escape-to-datadir").path to "symlink child resolving to dataDir",
            File(wsContainer, "escape-to-zcode").path to "symlink child resolving to .zcode",
        )

        for ((badWs, label) in rejectedCandidates) {
            for (mode in BrowserLocalScopeMode.entries) {
                for (downloadAuth in listOf(false, true)) {
                    val s = scope(mode = mode, workspace = badWs, downloadAuth = downloadAuth)
                    val policy = BrowserLocalScopePolicy(s)
                    val mapper = BrowserVirtualOriginMap(s, policy)
                    assertNull("workspace must be rejected ($label, $mode, auth=$downloadAuth): $badWs", policy.canonicalWorkspace)
                    assertNull("no ws host for rejected workspace ($label)", mapper.currentWorkspaceHost())
                    // 无有效工作区时，App 私有的 wsA/wsB 都不得借工作区名义放行，也不能用 wsA 的 ws host 映射。
                    assertFalse(policy.isAllowed(File(wsA, "index.html").path))
                    assertFalse(policy.isAllowed(File(wsB, "other.html").path))
                    assertNull(mapper.toVirtualUrl(File(wsA, "index.html").path))
                    assertFalse(mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.workspaceHost(wsA.canonicalPath)))
                }
            }
        }

        // Download 根本身不当工作区，但授权 Download 内的 HTML 仍按 Download 规则走 dl host（不会被吞进 ws host）。
        val dlScope = scope(mode = BrowserLocalScopeMode.Downloads, workspace = downloadDir.path, downloadAuth = true)
        val dlPolicy = BrowserLocalScopePolicy(dlScope)
        assertNull(dlPolicy.canonicalWorkspace)
        val dlAllowed = dlPolicy.evaluate(File(downloadDir, "page.html").path) as LocalAccessDecision.Allowed
        assertEquals(LocalFileRootKind.Download, dlAllowed.rootKind)
        val dlMap = BrowserVirtualOriginMap(dlScope, dlPolicy)
        val dlUrl = dlMap.toVirtualUrl(File(downloadDir, "page.html").path)!!
        assertEquals(BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath), URI(dlUrl).host)

        // sharedStorage 根本身不当工作区：Storage 档下 DCIM 仍走 SharedStorage（sr host），Download 档下 DCIM 拒绝。
        val sharedScope = scope(mode = BrowserLocalScopeMode.Storage, workspace = sharedStorage.path)
        val sharedPolicy = BrowserLocalScopePolicy(sharedScope)
        assertNull(sharedPolicy.canonicalWorkspace)
        val dcimAllowed = sharedPolicy.evaluate(File(dcimDir, "a.html").path) as LocalAccessDecision.Allowed
        assertEquals(LocalFileRootKind.SharedStorage, dcimAllowed.rootKind)
        val dcimUrl = BrowserVirtualOriginMap(sharedScope, sharedPolicy).toVirtualUrl(File(dcimDir, "a.html").path)!!
        assertEquals(BrowserVirtualOriginMap.sharedStorageHost(dcimDir.canonicalPath), URI(dcimUrl).host)
        assertFalse(BrowserVirtualOriginMap(sharedScope, sharedPolicy).isRegisteredVirtualHost(BrowserVirtualOriginMap.sharedStorageHost(sharedStorage.canonicalPath)))
        assertFalse(BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Downloads, workspace = sharedStorage.path)).isAllowed(File(dcimDir, "a.html").path))

        // App 专属外部私有目录本身也不能当工作区。
        val appExtPrivate = File(sharedStorage, "Android/data/com.example.app").apply { mkdirs() }
        synth(appExtPrivate, "page.html")
        val extPrivatePolicy = BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Storage, workspace = appExtPrivate.path, extraPrivate = listOf(appExtPrivate.path)))
        assertNull(extPrivatePolicy.canonicalWorkspace)
        assertFalse(extPrivatePolicy.isAllowed(File(appExtPrivate, "page.html").path))
    }

    // ── Storage 档范围与私有目录反例 ─────────────────────────────────────

    @Test
    fun `Storage scope expands to shared storage but App private non-workspace stays denied`() {
        val policy = BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Storage))
        val sharedDecision = policy.evaluate(File(dcimDir, "a.html").path) as LocalAccessDecision.Allowed
        assertEquals(LocalFileRootKind.SharedStorage, sharedDecision.rootKind)
        assertTrue(policy.isAllowed(File(downloadDir, "page.html").path))
        assertTrue(policy.isAllowed(File(wsA, "index.html").path))

        // App 私有目录（含其它内建工作区）在 Storage 档仍拒绝。
        assertFalse(policy.isAllowed(File(wsB, "other.html").path))
        assertFalse(policy.isAllowed(File(wsEvil, "evil.html").path))
        assertFalse(policy.isAllowed(File(dataDir, "files/ordinary.txt").path))
        assertFalse(policy.isAllowed(File(dataDir, "cache/tmp/page.html").path))
        assertFalse(policy.isAllowed(dataDir.path))
        assertDeniedEverywhere(File(dataDir, "shared_prefs/session.xml").path)
        assertDeniedEverywhere(File(dataDir, "files/run/private/engine-status.json").path)
        assertDeniedEverywhere(File(dataDir, "files/vault/vault.json").path)
        assertDeniedEverywhere(File(dataDir, "files/home/.zcode/v2/credential-secret").path)

        // 不在共享外部存储根内的系统/数据路径（沙箱模拟路径）即使 Storage 档也拒绝。
        assertFalse(policy.isAllowed("/data/local/tmp/a.html"))

        // Storage 档虚拟地址映射同样拒绝私有目录与跨根软链（sr- 按目录拆绑定：DCIM 的 sr host 只绑 DCIM 目录根）。
        val mapper = BrowserVirtualOriginMap(scope(mode = BrowserLocalScopeMode.Storage), policy)
        val srHost = BrowserVirtualOriginMap.sharedStorageHost(dcimDir.canonicalPath)
        assertTrue(mapper.isRegisteredVirtualHost(srHost))
        assertFalse("共享存储整卷根不注册 sr host", mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.sharedStorageHost(sharedStorage.canonicalPath)))
        symlink(File(dcimDir, "private-link"), File(dataDir, "files"))
        symlink(File(dcimDir, "wsA-link"), wsA)
        assertNull(mapper.resolveVirtualParts("https", srHost, "/private-link/ordinary.txt"))
        assertNull(mapper.resolveVirtualParts("https", srHost, "/private-link/vault/vault.json"))
        assertNull(mapper.resolveVirtualParts("https", srHost, "/wsA-link/index.html"))
        assertNull(mapper.toVirtualUrl(File(dcimDir, "private-link/ordinary.txt").path))
        // wsA 文件在 Storage 档依然映射到当前工作区 ws host，而不是 sr host。
        val wsUrlInStorage = mapper.toVirtualUrl(File(wsA, "index.html").path)!!
        assertEquals(BrowserVirtualOriginMap.workspaceHost(wsA.canonicalPath), URI(wsUrlInStorage).host)

        // Storage 档共享存储文件有 sr host，且能正确映射回来。
        val dcimUrl = mapper.toVirtualUrl(File(dcimDir, "a.html").path)!!
        assertEquals(srHost, URI(dcimUrl).host)
        assertEquals(File(dcimDir, "a.html").canonicalPath, mapper.resolveVirtualUrl(dcimUrl))
    }

    @Test
    fun `Storage extra app private roots and empty shared roots fail closed`() {
        val appExtPrivate = File(sharedStorage, "Android/data/com.example.app").apply { mkdirs() }
        synth(appExtPrivate, "secret-cache.html")
        val policy = BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Storage, extraPrivate = listOf(appExtPrivate.path)))
        assertFalse(policy.isAllowed(File(appExtPrivate, "secret-cache.html").path))
        assertTrue(policy.isAllowed(File(dcimDir, "a.html").path))

        val noSharedRoots = BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Storage, sharedRoots = emptyList()))
        assertFalse(noSharedRoots.isAllowed(File(dcimDir, "a.html").path))
        assertTrue(noSharedRoots.isAllowed(File(wsA, "index.html").path))

        val invalidAppData = BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Storage, appDir = ""))
        assertFalse(invalidAppData.isAllowed(File(wsA, "index.html").path))
        assertFalse(invalidAppData.isAllowed(File(dcimDir, "a.html").path))
    }

    @Test
    fun `canonical root slash rejected for appDataDir Download and Storage shared roots`() {
        val outsideSharedDir = tmp.newFolder("outside-shared-root")
        synth(outsideSharedDir, "page.html")
        val outsideSharedFile = File(outsideSharedDir, "page.html").path

        // 1) appDataDir canonical 为 "/"：canonicalAppData 为 null，任何目标一律 AppDataUnavailable，不注册 ws/dl host。
        for (mode in BrowserLocalScopeMode.entries) {
            val s = scope(mode = mode, appDir = "/", workspace = wsA.path)
            val policy = BrowserLocalScopePolicy(s)
            val mapper = BrowserVirtualOriginMap(s, policy)
            assertNull(policy.canonicalAppData)
            assertNull(policy.canonicalWorkspace)
            assertNull(mapper.currentWorkspaceHost())
            val probes = listOf(wsA.path + "/index.html", downloadDir.path + "/page.html", "/", "/etc/hostname", outsideSharedFile)
            for (probe in probes) {
                val decision = policy.evaluate(probe)
                assertTrue("expected Denied for $probe when appDataDir='/', got $decision", decision is LocalAccessDecision.Denied)
                assertEquals(LocalDenyReason.AppDataUnavailable, (decision as LocalAccessDecision.Denied).reason)
                assertFalse(policy.isAllowed(probe))
                assertNull(mapper.toVirtualUrl(probe))
            }
        }

        // 2) downloadPath canonical 为 "/"：Download 专项根不可用、不注册任何 dl host，绝不把 "/" 当 Download 根放行。
        // 2a. 不叠加共享存储外扩（sharedRoots 为空）时：Download 目录在两档都直接拒绝。
        for (mode in BrowserLocalScopeMode.entries) {
            for (auth in listOf(false, true)) {
                val s = scope(mode = mode, downloadPath = "/", downloadAuth = auth, sharedRoots = emptyList())
                val policy = BrowserLocalScopePolicy(s)
                val mapper = BrowserVirtualOriginMap(s, policy)
                assertNull(policy.canonicalDownload)
                assertFalse(policy.isAllowed(File(downloadDir, "page.html").path))
                assertFalse(policy.isAllowed("/"))
                assertFalse(policy.isAllowed("/etc/hostname"))
                assertNull(mapper.toVirtualUrl(File(downloadDir, "page.html").path))
                assertFalse(mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.downloadHost("/")))
                assertFalse(mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath)))
                assertTrue(policy.isAllowed(File(wsA, "index.html").path))
            }
        }
        // 2b. 同时配置了正常 sharedStorageRoots：Storage 档把 <sharedStorage>/Download 当普通共享存储子目录放行（sr host），
        //     但绝不走 Download 规则、绝不生成 dl host，且 "/" 本身仍拒绝。
        for (auth in listOf(false, true)) {
            val s = scope(mode = BrowserLocalScopeMode.Storage, downloadPath = "/", downloadAuth = auth, sharedRoots = listOf(sharedStorage.path))
            val policy = BrowserLocalScopePolicy(s)
            val mapper = BrowserVirtualOriginMap(s, policy)
            assertNull(policy.canonicalDownload)
            assertFalse(policy.isAllowed("/"))
            assertFalse(policy.isAllowed("/etc/hostname"))
            assertFalse(mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.downloadHost("/")))
            assertFalse(mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath)))
            val dlDirDecision = policy.evaluate(File(downloadDir, "page.html").path) as LocalAccessDecision.Allowed
            assertEquals(LocalFileRootKind.SharedStorage, dlDirDecision.rootKind)
            val url = mapper.toVirtualUrl(File(downloadDir, "page.html").path)!!
            assertEquals(BrowserVirtualOriginMap.sharedStorageHost(downloadDir.canonicalPath), URI(url).host)
            // Downloads 档下没有共享存储外扩，Download 目录仍拒绝。
            assertFalse(BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Downloads, downloadPath = "/", downloadAuth = auth)).isAllowed(File(downloadDir, "page.html").path))
            assertTrue(policy.isAllowed(File(dcimDir, "a.html").path))
        }

        // 3) sharedStorageRoots 里放 "/"：不注册 "/" 的 sr host，不把整棵文件系统扩进 Storage 档。
        // 3a. 只给 "/"：等效无有效共享根（Storage 不外扩）；当前工作区与授权 Download 不受影响。
        run {
            val s = scope(mode = BrowserLocalScopeMode.Storage, sharedRoots = listOf("/"), downloadAuth = true)
            val policy = BrowserLocalScopePolicy(s)
            val mapper = BrowserVirtualOriginMap(s, policy)
            assertTrue(policy.canonicalSharedStorageRoots.isEmpty())
            assertFalse(mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.sharedStorageHost("/")))
            assertFalse(policy.isAllowed(File(dcimDir, "a.html").path))
            assertFalse(policy.isAllowed(outsideSharedFile))
            assertFalse(policy.isAllowed("/"))
            assertNull(mapper.toVirtualUrl(File(dcimDir, "a.html").path))
            assertNull(mapper.toVirtualUrl(outsideSharedFile))
            assertTrue(policy.isAllowed(File(wsA, "index.html").path))
            assertTrue(policy.isAllowed(File(downloadDir, "page.html").path))
        }
        // 3b. "/" 与正常 sharedStorage 混给：只保留正常 sharedStorage；sharedStorage 之外的沙箱目录仍拒绝。
        run {
            val s = scope(mode = BrowserLocalScopeMode.Storage, sharedRoots = listOf("/", sharedStorage.path), downloadAuth = false)
            val policy = BrowserLocalScopePolicy(s)
            val mapper = BrowserVirtualOriginMap(s, policy)
            assertEquals(listOf(sharedStorage.canonicalPath), policy.canonicalSharedStorageRoots)
            assertFalse(mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.sharedStorageHost("/")))
            assertFalse(policy.isAllowed(outsideSharedFile))
            assertFalse(policy.isAllowed("/etc/hostname"))
            assertNull(mapper.toVirtualUrl(outsideSharedFile))
            assertTrue(policy.isAllowed(File(dcimDir, "a.html").path))
            val dcimUrl = mapper.toVirtualUrl(File(dcimDir, "a.html").path)!!
            assertEquals(BrowserVirtualOriginMap.sharedStorageHost(dcimDir.canonicalPath), URI(dcimUrl).host)
        }

        // 4) extraAppPrivateRoots 里混 "/" 也不污染判定：剔除 "/"，正常按 appDataDir 等真实私有根判定。
        run {
            val policy = BrowserLocalScopePolicy(scope(mode = BrowserLocalScopeMode.Storage, extraPrivate = listOf("/")))
            assertTrue(policy.isAllowed(File(wsA, "index.html").path))
            assertFalse(policy.isAllowed(File(wsB, "other.html").path))
            assertFalse(policy.isAllowed(outsideSharedFile))
        }
    }

    @Test
    fun `isLoadable legacy counterpart still untouched and new policy fixes its holes`() {
        // 旧 BrowserLocalAccessTest 对应的旧逻辑在 dataDir 根下放行私有子树；新策略明确拒绝。
        val realishAppDir = "/data/user/0/com.tangzhuo.zcode.android"
        // 纯字符串段边界比较（不依赖沙箱外存在路径）：
        assertFalse(LocalPathRules.isWithinRoot("$realishAppDir/files/home/.zcode/v2", "${realishAppDir}2"))
        val policy = BrowserLocalScopePolicy(scope())
        for (sub in listOf("shared_prefs/session.xml", "databases/tasks.db", "files/run/private/engine-status.json", "files/vault/vault.json", "files/home/.zcode/v2/credential-secret")) {
            assertFalse(policy.isAllowed(File(dataDir, sub).path))
        }
    }

    // ── 虚拟地址 host 隔离与正例映射 ─────────────────────────────────────

    @Test
    fun `each workspace has distinct deterministic valid host not loopback or document viewer host`() {
        val hostA = BrowserVirtualOriginMap.workspaceHost(wsA.canonicalPath)
        val hostB = BrowserVirtualOriginMap.workspaceHost(wsB.canonicalPath)
        assertNotEquals(hostA, hostB)
        assertTrue(hostA.startsWith("ws-") && hostA.endsWith(BrowserVirtualOriginMap.HOST_SUFFIX))
        val label = hostA.substringBefore('.')
        assertTrue(label.length <= 63)
        assertTrue(label.matches(Regex("[a-z0-9-]+")))
        assertFalse(hostA.contains("localhost"))
        assertFalse(hostA.contains("127.0.0.1"))
        assertNotEquals("appassets.androidplatform.net", hostA)
        assertTrue(hostA.endsWith(".invalid"))

        // canonical 路径决定 host：经工作区软链别名访问同一 canonical 工作区得到同一 host。
        symlink(File(sharedStorage, "wsA-alias"), wsA)
        assertEquals(hostA, BrowserVirtualOriginMap.workspaceHost(File(sharedStorage, "wsA-alias").canonicalPath))
        assertEquals(hostA, BrowserVirtualOriginMap(scope()).currentWorkspaceHost())
    }

    @Test
    fun `cross workspace virtual hosts are rejected in both modes`() {
        for (mode in BrowserLocalScopeMode.entries) {
            val scopeA = scope(mode = mode)
            val mapA = BrowserVirtualOriginMap(scopeA)
            val mapB = BrowserVirtualOriginMap(scope(mode = mode, workspace = wsB.path))
            val hostB = BrowserVirtualOriginMap.workspaceHost(wsB.canonicalPath)
            assertEquals(hostB, mapB.currentWorkspaceHost())
            assertNotEquals(mapA.currentWorkspaceHost(), hostB)
            assertFalse(mapA.isRegisteredVirtualHost(hostB))

            // A 的映射器不认识 B 的 host，即使 B 的文件存在也不解析。
            assertNull(mapA.resolveVirtualParts("https", hostB, "/other.html"))
            assertNull(mapA.resolveVirtualUrl("https://$hostB/other.html"))
            assertNull(mapA.resolveVirtualParts("https", hostB, "/%69ndex.html"))

            // 反过来 B 也不认识 A 的 host。
            val hostA = mapA.currentWorkspaceHost()!!
            assertNull(mapB.resolveVirtualParts("https", hostA, "/index.html"))
        }
    }

    @Test
    fun `workspace HTML virtual URL supports relative CSS JS image and root-relative resources`() {
        val mapper = BrowserVirtualOriginMap(scope())
        val htmlFile = File(wsA, "site/page.html")
        val htmlUrl = mapper.toVirtualUrl(htmlFile.path)!!
        assertEquals("https://${mapper.currentWorkspaceHost()}/site/page.html", htmlUrl)
        assertFalse(htmlUrl.contains("?path="))
        assertFalse(htmlUrl.contains("/file?"))
        assertFalse(htmlUrl.startsWith("file:"))

        val base = URI(htmlUrl)
        val cases = listOf(
            "css/app.css" to File(wsA, "site/css/app.css"),
            "./js/app.js" to File(wsA, "site/js/app.js"),
            "img/logo.png" to File(wsA, "site/img/logo.png"),
            "../shared/common.css" to File(wsA, "shared/common.css"),
            "css/app.css?v=123#top" to File(wsA, "site/css/app.css"),
            "/style.css" to File(wsA, "style.css"),
            "/site/img/logo.png" to File(wsA, "site/img/logo.png"),
        )
        for ((relativeRef, expectedFile) in cases) {
            val resolvedUrl = base.resolve(relativeRef).toString()
            val mapped = mapper.resolveVirtualUrl(resolvedUrl)
            assertEquals("relative=$relativeRef resolvedUrl=$resolvedUrl", expectedFile.canonicalPath, mapped)
        }

        // 浏览器 WHATWG URL 解析会把越过根的 .. 收在虚拟 host 根内（/../../x → /x）：绝不落到 App 真实 shared_prefs。
        val browserNormalized = "https://${mapper.currentWorkspaceHost()}/shared_prefs/session.xml"
        val mappedBrowser = mapper.resolveVirtualUrl(browserNormalized)
        assertEquals(File(wsA, "shared_prefs/session.xml").canonicalPath, mappedBrowser)
        assertNotEquals(File(dataDir, "shared_prefs/session.xml").canonicalPath, mappedBrowser)

        // java.net.URI 是 RFC 2396 语义，resolve("../../...") 会残留 /../；原型对残留字面 .. 段失败关闭返回 null（同样不越界）。
        val javaResolvedLeftover = base.resolve("../../shared_prefs/session.xml").toString()
        assertTrue(URI(javaResolvedLeftover).rawPath.contains(".."))
        assertNull(mapper.resolveVirtualUrl(javaResolvedLeftover))

        // 工作区根 HTML 的相对路径也正常。
        val rootHtmlUrl = mapper.toVirtualUrl(File(wsA, "index.html").path)!!
        assertEquals(File(wsA, "style.css").canonicalPath, mapper.resolveVirtualUrl(URI(rootHtmlUrl).resolve("style.css").toString()))
    }

    @Test
    fun `non ASCII space and percent filenames round trip through virtual URL`() {
        val mapper = BrowserVirtualOriginMap(scope())
        val unicodeFile = File(wsA, "空间/图 1.png")
        val unicodeUrl = mapper.toVirtualUrl(unicodeFile.path)!!
        assertFalse(unicodeUrl.contains(" "))
        assertEquals(unicodeFile.canonicalPath, mapper.resolveVirtualUrl(unicodeUrl))

        // 普通含 % 文件名（编码后 %25，解码一次不含合法 %XX）可往返。
        val percentFile = File(wsA, "100%.txt")
        val percentUrl = mapper.toVirtualUrl(percentFile.path)!!
        assertTrue(percentUrl.endsWith("/100%25.txt"))
        assertEquals(percentFile.canonicalPath, mapper.resolveVirtualUrl(percentUrl))

        // 名字本身像二次编码（100%2e.txt）：保守拒绝并记录为已知取舍。
        assertNull(mapper.resolveVirtualUrl("https://${mapper.currentWorkspaceHost()}/100%252e.txt"))
    }

    @Test
    fun `authorized Download HTML has its own origin and relative resources work`() {
        val scopeDownloads = scope(downloadAuth = true)
        val mapper = BrowserVirtualOriginMap(scopeDownloads)
        val wsHost = mapper.currentWorkspaceHost()!!
        val htmlUrl = mapper.toVirtualUrl(File(downloadDir, "page.html").path)!!
        val dlHost = URI(htmlUrl).host!!
        assertEquals(BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath), dlHost)
        assertNotEquals(wsHost, dlHost)
        assertTrue(mapper.isRegisteredVirtualHost(dlHost))

        assertEquals(File(downloadDir, "dl.css").canonicalPath, mapper.resolveVirtualUrl(URI(htmlUrl).resolve("dl.css").toString()))
        assertEquals(File(downloadDir, "sub/nested.html").canonicalPath, mapper.resolveVirtualUrl(URI(htmlUrl).resolve("sub/nested.html").toString()))
        // 从根下的 page.html 引用 ../a.html：浏览器 WHATWG 规范化成 /a.html（仍锁在 dl host 根内），不会跑到 Download 外面。
        val normalizedAboveRoot = "https://$dlHost/a.html"
        val mappedInDownload = mapper.resolveVirtualUrl(normalizedAboveRoot)
        assertEquals(File(downloadDir, "a.html").canonicalPath, mappedInDownload)
        assertFalse(File(mappedInDownload!!).exists())
        // 未经浏览器规范化、仍带 /../ 的原始串直接打到原型：失败关闭返回 null，也不读 Download 父目录。
        assertNull(mapper.resolveVirtualParts("https", dlHost, "/../a.html"))

        // 未授权 Download：没有 Download host 绑定，文件路径也不允许。
        val noAuthMap = BrowserVirtualOriginMap(scope(downloadAuth = false))
        assertNull(noAuthMap.toVirtualUrl(File(downloadDir, "page.html").path))
        assertNull(noAuthMap.resolveVirtualParts("https", dlHost, "/page.html"))
        assertFalse(noAuthMap.isRegisteredVirtualHost(dlHost))
    }

    // ── /file?path= 形式与编码 / 双重编码反例 ───────────────────────────

    @Test
    fun `file query endpoint form is never special and cannot escape workspace`() {
        val mapper = BrowserVirtualOriginMap(scope())
        val wsHost = mapper.currentWorkspaceHost()!!
        val vaultPath = File(dataDir, "files/vault/vault.json").canonicalPath
        val crafted = "https://$wsHost/file?path=${LocalPathRules.encodeSegment(vaultPath)}"
        val mapped = mapper.resolveVirtualUrl(crafted)
        assertEquals("query must be ignored and path treated as plain relative file inside workspace", File(wsA, "file").canonicalPath, mapped)
        assertFalse(mapped == vaultPath)

        // 根路径带 path 参数因空路径直接拒绝。
        assertNull(mapper.resolveVirtualUrl("https://$wsHost/?path=${LocalPathRules.encodeSegment(vaultPath)}"))
        // toVirtualUrl 生成的地址从不携带原始本地绝对路径。
        val generated = mapper.toVirtualUrl(File(wsA, "index.html").path)!!
        assertFalse(generated.contains(wsA.canonicalPath))
        assertNull(URI(generated).query)
    }

    @Test
    fun `virtual path rejects dot segments backslashes NUL control and malformed escapes`() {
        val mapper = BrowserVirtualOriginMap(scope())
        val host = mapper.currentWorkspaceHost()!!
        val badEncodedPaths = listOf(
            // 空路径与一切空段（不折叠连续斜杠、不去尾斜杠）
            "", "/", "//", "///", "//index.html", "///index.html",
            "/index.html/", "/site/", "/site/css/app.css/", "/a//b.css", "/site//css/app.css", "/site///css/app.css", "/a/b/", "//../index.html",
            "/../index.html", "/./index.html", "/a/../b.html", "/a/./b.html",
            "/%2e%2e/index.html", "/%2E%2E/index.html", "/%2e/index.html", "/%2E/index.html",
            "/a%2fb", "/a%2Fb", "/%2e%2e%2fvault.json", "/..%2f..%2fshared_prefs%2fsession.xml",
            "/a%5cb", "/a%5Cb", "/..%5cshared_prefs%5csession.xml",
            "/a\\..\\b.html", "\\index.html",
            "/%00.html", "/a%00b.html", "/a%1fb", "/a%7fb", "/a\u0000b",
            "/%FF.html", "/%C3%28.html", "/%zz.html", "/%", "/%2", "/a/%",
        )
        for (bad in badEncodedPaths) {
            assertNull("expected null for encodedPath='$bad'", mapper.resolveVirtualParts("https", host, bad))
        }

        // 字符串入口遇到非法 URI / 反斜杠也不抛异常，失败关闭；连续斜杠/尾斜杠同样拒绝，而干净单斜杠 URL 正常映射。
        assertNull(mapper.resolveVirtualUrl(null))
        assertNull(mapper.resolveVirtualUrl(""))
        assertNull(mapper.resolveVirtualUrl("https://$host/a\\..\\b"))
        assertNull(mapper.resolveVirtualUrl("https://$host/a b.html"))
        assertNull(mapper.resolveVirtualUrl("https://$host//index.html"))
        assertNull(mapper.resolveVirtualUrl("https://$host/index.html/"))
        assertNull(mapper.resolveVirtualUrl("https://$host/site//css/app.css"))
        assertEquals(File(wsA, "index.html").canonicalPath, mapper.resolveVirtualUrl("https://$host/index.html"))
        assertEquals(File(wsA, "site/css/app.css").canonicalPath, mapper.resolveVirtualUrl("https://$host/site/css/app.css"))
    }

    @Test
    fun `double and triple percent encoding traversal is rejected`() {
        val mapper = BrowserVirtualOriginMap(scope())
        val host = mapper.currentWorkspaceHost()!!
        val attacks = listOf(
            "/%252e%252e/index.html",                     // %2e%2e 二次编码
            "/%252e%252e%252f..%252fshared_prefs",        // 混合
            "/%252e%252e%252fshared_prefs%252fsession.xml", // 整段 ../shared_prefs/... 二次编码
            "/%2e%2e%252f..%252findex.html",
            "/%25252e%25252e/index.html",                 // 三次编码 .
            "/%25252f",                                   // 三次编码 /
            "/..%252findex.html",
            "/%255c",                                     // 二次编码反斜杠：解一次残留 %5c
            "/%2530%2530.html",                           // 解码后仍是 %30%30
        )
        for (attack in attacks) {
            assertNull("expected double/triple encoding rejected: $attack", mapper.resolveVirtualParts("https", host, attack))
            assertNull(mapper.resolveVirtualUrl("https://$host$attack"))
        }
    }

    @Test
    fun `only https default port without userInfo and registered host are accepted`() {
        val mapper = BrowserVirtualOriginMap(scope())
        val host = mapper.currentWorkspaceHost()!!
        val okParts = mapper.resolveVirtualParts("https", host, "/index.html")
        assertEquals(File(wsA, "index.html").canonicalPath, okParts)
        assertEquals(okParts, mapper.resolveVirtualParts("HTTPS", host.uppercase(), "/index.html", port = 443))
        assertEquals(okParts, mapper.resolveVirtualParts("https", host, "/index.html", port = -1))
        // 普通字符的百分号编码按一次解码还原；但编码点号 %2e 已被 decodeSegmentStrict 保守拒绝（见上面测试）。
        assertEquals(okParts, mapper.resolveVirtualParts("https", host, "/%69ndex.html"))

        assertNull(mapper.resolveVirtualParts("http", host, "/index.html"))
        assertNull(mapper.resolveVirtualParts("file", host, "/index.html"))
        assertNull(mapper.resolveVirtualParts(null, host, "/index.html"))
        assertNull(mapper.resolveVirtualParts("https", null, "/index.html"))
        assertNull(mapper.resolveVirtualParts("https", "", "/index.html"))
        assertNull(mapper.resolveVirtualParts("https", host, "/index.html", port = 8443))
        assertNull(mapper.resolveVirtualParts("https", host, "/index.html", port = 80))
        assertNull(mapper.resolveVirtualParts("https", host, "/index.html", hasUserInfo = true))

        assertNull(mapper.resolveVirtualUrl("http://$host/index.html"))
        assertNull(mapper.resolveVirtualUrl("file://$host/index.html"))
        assertNull(mapper.resolveVirtualUrl("file:///data/user/0/x/shared_prefs/session.xml"))
        assertNull(mapper.resolveVirtualUrl("https://user@$host/index.html"))
        assertNull(mapper.resolveVirtualUrl("https://$host:8443/index.html"))

        for (foreign in listOf("appassets.androidplatform.net", "localhost", "127.0.0.1", "example.com", "zcode-workspace.invalid")) {
            assertNull(mapper.resolveVirtualParts("https", foreign, "/index.html"))
            assertNull(mapper.resolveVirtualUrl("https://$foreign/index.html"))
        }
    }

    @Test
    fun `MIME lookup covers local web resources and defaults to octet-stream`() {
        assertEquals("text/html", LocalPathRules.mimeTypeFor("index.html"))
        assertEquals("text/css", LocalPathRules.mimeTypeFor("site/css/app.css"))
        assertEquals("text/javascript", LocalPathRules.mimeTypeFor("a/app.mjs"))
        assertEquals("text/javascript", LocalPathRules.mimeTypeFor("a/app.js"))
        assertEquals("image/png", LocalPathRules.mimeTypeFor("img/logo.png"))
        assertEquals("image/svg+xml", LocalPathRules.mimeTypeFor("icon.SVG"))
        assertEquals("application/wasm", LocalPathRules.mimeTypeFor("mod.wasm"))
        assertEquals("font/woff2", LocalPathRules.mimeTypeFor("f.woff2"))
        assertEquals("application/octet-stream", LocalPathRules.mimeTypeFor("unknown.bin"))
        assertEquals("application/octet-stream", LocalPathRules.mimeTypeFor("no-extension"))
        assertEquals("utf-8", LocalPathRules.textEncodingFor("text/css"))
        assertEquals("utf-8", LocalPathRules.textEncodingFor("image/svg+xml"))
        assertNull(LocalPathRules.textEncodingFor("image/png"))
    }

    // ── P0-1 审查补测：extraAppPrivate 祖先、/system /proc、mapNotNull 丢名单、rootKind 一致、按目录/工作区拆 sr/dl 源 ──

    @Test
    fun `computeCanonicalWorkspace rejects extraAppPrivate ancestors and slash system proc candidates`() {
        val appExtPrivate = File(sharedStorage, "Android/data/com.example.app").apply { mkdirs() }
        synth(appExtPrivate, "private.html")
        val androidDataDir = File(sharedStorage, "Android/data").apply { mkdirs() }
        val androidDir = File(sharedStorage, "Android").apply { mkdirs() }
        val candidates = listOf(appExtPrivate.path, androidDataDir.path, androidDir.path, sharedStorage.path)
        for (candidate in candidates) {
            for (mode in BrowserLocalScopeMode.entries) {
                val s = scope(mode = mode, workspace = candidate, extraPrivate = listOf(appExtPrivate.path))
                val p = BrowserLocalScopePolicy(s)
                assertNull("extraAppPrivate 本身或其祖先必须拒绝作工作区：$candidate", p.canonicalWorkspace)
                assertNull(BrowserVirtualOriginMap(s, p).currentWorkspaceHost())
                assertFalse(p.isAllowed(File(appExtPrivate, "private.html").path))
            }
        }
        // 嵌套一层 extraPrivate 目标不在 workspace 容器内时（extra 在 sharedStorage 下）：真实候选即非内建工作区，不能借私有根混入。
        // 系统/虚拟路径判定纯函数与 appDataDir=/system、workspace=/system 或 /proc 都失败关闭：
        for (sys in listOf("/system", "/system/framework", "/proc", "/proc/1/maps", "/sys/kernel", "/dev/null", "/vendor/lib")) {
            assertTrue("isSystemOrVirtualPath($sys) 应为 true", LocalPathRules.isSystemOrVirtualPath(sys))
        }
        assertFalse(LocalPathRules.isSystemOrVirtualPath(wsA.canonicalPath))
        assertNull(BrowserLocalScopePolicy(scope(appDir = "/system")).canonicalAppData)
        for (bad in listOf("/system", "/proc")) {
            val p = BrowserLocalScopePolicy(scope(workspace = bad))
            assertNull(p.canonicalWorkspace)
            assertFalse(p.isAllowed("$bad/some-file.html"))
        }
    }

    @Test
    fun `protected list never drops entries and lexical protected names stay denied after symlink retargeting`() {
        // 策略构造后改变受保护目录的软链指向：词法受保护路径名与 canonical 目标双侧都拒。
        val vaultDir = File(dataDir, "files/vault").apply { mkdirs() }
        val outside2 = tmp.newFolder("vault-target-2")
        synth(outside2, "vault.json")

        // setUp 已在 files/vault 下建了 vault.json（非空目录）：用 renameTo 腾位换成指向**正常授权 Download 目录**的软链。
        // 这样若 canonical protected 根列表漏掉这一项，downloadDir/page.html 就会因 Download 规则被放行（精准测出丢名单失败关闭）；
        // 不漏掉则 canonical protected 根覆盖 downloadDir，Download 文件也被永久拒绝保护。
        val movedVault = File(dataDir, "files/vault-moved-backup")
        assertTrue(vaultDir.renameTo(movedVault))
        symlink(vaultDir, downloadDir)
        val policy = BrowserLocalScopePolicy(scope(downloadAuth = true))
        assertFalse(
            "files/vault 软链到 Download 后，其 canonical 目标必须进入永久受保护根而不被 Download 放行",
            policy.isAllowed(File(downloadDir, "page.html").path),
        )
        assertFalse(policy.isAllowed(File(vaultDir, "page.html").path))

        // 策略存活期间换链到 outside2（一个普通目录）：词法受保护路径名仍拦住原名路径（返回 ProtectedOrSecret，而不是漏到其它规则）。
        assertTrue(vaultDir.delete()) // 只删软链本身
        symlink(vaultDir, outside2)
        val viaOriginalName = File(dataDir, "files/vault/vault.json").path
        assertEquals(LocalAccessDecision.Denied(LocalDenyReason.ProtectedOrSecret), policy.evaluate(viaOriginalName))
        // 工作区内软链指向受保护目录的 canonical 目标同理拒绝。
        val wsLink = File(wsA, "to-vault-link")
        symlink(wsLink, downloadDir)
        assertNull(BrowserVirtualOriginMap(scope(), policy).toVirtualUrl(File(wsA, "to-vault-link/page.html").path))
    }

    @Test
    fun `resolveVirtualParts enforces rootKind equals binding kind and sr bindings split by directory not whole volume`() {
        val projectsDir = File(sharedStorage, "projects").apply { mkdirs() }
        synth(projectsDir, "public-note.txt")
        val s = scope(mode = BrowserLocalScopeMode.Storage, workspace = externalProject.path, downloadAuth = true)
        val policy = BrowserLocalScopePolicy(s)
        val mapper = BrowserVirtualOriginMap(s, policy)

        val wsHost = mapper.currentWorkspaceHost()!!
        val dlHost = BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath)
        val srDcimHost = BrowserVirtualOriginMap.sharedStorageHost(dcimDir.canonicalPath)
        val srProjectsHost = BrowserVirtualOriginMap.sharedStorageHost(projectsDir.canonicalPath)
        val srDownloadHost = BrowserVirtualOriginMap.sharedStorageHost(downloadDir.canonicalPath)

        // 四个 origin host 全不相同：工作区、Download、DCIM、projects 目录互不共用源。
        assertEquals(4, setOf(wsHost, dlHost, srDcimHost, srProjectsHost).size)
        assertTrue(mapper.isRegisteredVirtualHost(srDcimHost))
        assertTrue(mapper.isRegisteredVirtualHost(srProjectsHost))
        assertTrue("Download 目录作为顶层目录也有按目录 sr 绑定，但它不能服务 rootKind=Download 的文件", mapper.isRegisteredVirtualHost(srDownloadHost))

        // sr-projects 绑定里包含当前外部工作区 ext-proj（物理路径在 projects 下）：因 rootKind=Workspace != SharedStorage 被拒绝。
        assertNull("sr-projects 不得同源读取工作区 ext-proj", mapper.resolveVirtualParts("https", srProjectsHost, "/ext-proj/index.html"))
        assertNull(mapper.resolveVirtualParts("https", srProjectsHost, "/ext-proj/css/app.css"))
        // sr-DCIM 绑定不能读工作区（无论猜路径还是 ../ 形式）：/ws 路径在 DCIM 根下无工作区文件，且 host 也不同源。
        // sr-DCIM 的 URL 根就是 DCIM 目录：/ext-proj/index.html 只会落到 DCIM 内部同名相对路径（这里磁盘不存在），绝不映射到 /projects/ext-proj 工作区！
        val dcimLocalCandidate = mapper.resolveVirtualParts("https", srDcimHost, "/ext-proj/index.html")
        assertEquals(File(dcimDir, "ext-proj/index.html").canonicalPath, dcimLocalCandidate)
        assertTrue(dcimLocalCandidate!!.startsWith(dcimDir.canonicalPath + "/"))
        assertNull(mapper.resolveVirtualParts("https", srDcimHost, "/../projects/ext-proj/index.html"))

        // sr-Download 绑定因 rootKind=Download != SharedStorage 不能服务 Download 文件（Download 文件必须走 dl- origin）；
        // 反向 dl-Download 绑定也不能借 sr/Storage 把普通共享存储当 Download 发。
        assertNull("sr-Download 不得服务 rootKind=Download 文件（rootKind==binding.kind）",
            mapper.resolveVirtualParts("https", srDownloadHost, "/page.html"))
        assertEquals(File(downloadDir, "page.html").canonicalPath, mapper.resolveVirtualParts("https", dlHost, "/page.html"))
        assertEquals("https://$dlHost/page.html", mapper.toVirtualUrl(File(downloadDir, "page.html").path))
        assertNotEquals(srDownloadHost, dlHost)

        // 工作区自己的 ws host 只服务本工作区 rootKind：DCIM 文件不在 ws 根内，外部软链指向 DCIM 也不挂到 ws origin 下。
        symlink(File(externalProject, "to-dcim"), dcimDir)
        assertNull(mapper.resolveVirtualParts("https", wsHost, "/to-dcim/a.html"))
        // 但 mapper.toVirtualUrl 对 DCIM 文件给出 DCIM 自己的 sr host（而不是当前 ws host）：
        val dcimVirtual = mapper.toVirtualUrl(File(dcimDir, "a.html").path)!!
        assertEquals(srDcimHost, URI(dcimVirtual).host)
        assertEquals(File(dcimDir, "a.html").canonicalPath, mapper.resolveVirtualParts("https", srDcimHost, "/a.html"))
    }

    @Test
    fun `allowLocalFiles false turns off every binding and Download path override cannot cover whole shared storage`() {
        // downloadPath 故意配成 sharedStorage 根本身：为避免 dl- 整卷 origin，canonicalDownload 被剔除，不注册 dl- host。
        val weirdDownload = BrowserLocalScope(
            mode = BrowserLocalScopeMode.Downloads,
            appDataDir = dataDir.path,
            workspacePath = wsA.path,
            downloadPath = sharedStorage.path,
            downloadAuthorized = true,
            sharedStorageRoots = listOf(sharedStorage.path),
        )
        val weirdPolicy = BrowserLocalScopePolicy(weirdDownload)
        val weirdMap = BrowserVirtualOriginMap(weirdDownload, weirdPolicy)
        assertNull("downloadPath == sharedStorage 根时不能把它当 Download 根", weirdPolicy.canonicalDownload)
        assertFalse("dl- 不得绑定共享存储整卷根", weirdMap.isRegisteredVirtualHost(BrowserVirtualOriginMap.downloadHost(sharedStorage.canonicalPath)))
        assertFalse(weirdPolicy.isAllowed(File(dcimDir, "a.html").path))

        // allowLocalFiles=false：所有类型（工作区/Download/Storage）都拒绝，无任何 host 注册。
        val disabled = scope(mode = BrowserLocalScopeMode.Storage, downloadAuth = true).copy(allowLocalFiles = false)
        val dp = BrowserLocalScopePolicy(disabled)
        val dm = BrowserVirtualOriginMap(disabled, dp)
        assertFalse(dp.isAllowed(File(wsA, "index.html").path))
        assertFalse(dp.isAllowed(File(downloadDir, "page.html").path))
        assertFalse(dp.isAllowed(File(dcimDir, "a.html").path))
        assertNull(dm.currentWorkspaceHost())
        assertFalse(dm.isRegisteredVirtualHost(BrowserVirtualOriginMap.downloadHost(downloadDir.canonicalPath)))
        assertFalse(dm.isRegisteredVirtualHost(BrowserVirtualOriginMap.sharedStorageHost(dcimDir.canonicalPath)))
    }
}
