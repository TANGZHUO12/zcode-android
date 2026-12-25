package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

/**
 * 内置浏览器本地文件范围的新策略测试（替换旧 `allowsLocalPath` 语义：旧测试断言「App 私有目录根都放行 / Storage 不限」是 P0-1 漏洞本身）。
 * 现在口径：当前工作区（界面当前打开的任务）+ 取得「所有文件访问」授权后的 Download；「整个存储」也只扩共享存储子目录且永久排除秘密/受保护目录与 App 私有非工作区目录。
 */
class BrowserLocalAccessTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private data class Fixture(
        val appDir: File,
        val wsA: File,
        val wsB: File,
        val shared: File,
        val downloads: File,
        val dcim: File,
    )

    private fun fixture(): Fixture {
        val appDir = tmp.newFolder("app-data")
        val wsA = File(appDir, "files/home/.zcode/workspace/wsA").apply { mkdirs() }
        val wsB = File(appDir, "files/home/.zcode/workspace/wsB").apply { mkdirs() }
        val shared = File(tmp.root, "storage/emulated/0").apply { mkdirs() }
        val downloads = File(shared, "Download").apply { mkdirs() }
        val dcim = File(shared, "DCIM").apply { mkdirs() }
        for (f in listOf(
            File(wsA, "index.html"), File(wsB, "b.html"), File(downloads, "dl.html"), File(dcim, "cam.html"),
            File(appDir, "files/ordinary.txt"), File(appDir, "shared_prefs/prefs.xml"), File(appDir, "databases/db.sqlite"),
            File(appDir, "files/vault/vault.json"), File(appDir, "files/run/private/token"), File(appDir, "files/home/.zcode/v2/cred"),
        )) {
            f.parentFile?.mkdirs()
            f.writeText("synthetic")
        }
        return Fixture(appDir, wsA, wsB, shared, downloads, dcim)
    }

    private fun scopeFor(
        f: Fixture,
        mode: BrowserLocalScopeMode = BrowserLocalScopeMode.Downloads,
        ws: String? = f.wsA.path,
        downloadAuth: Boolean = true,
        allowLocal: Boolean = true,
    ) = BrowserLocalScope(
        mode = mode,
        appDataDir = f.appDir.path,
        workspacePath = ws,
        downloadPath = f.downloads.path,
        downloadAuthorized = downloadAuth,
        sharedStorageRoots = listOf(f.shared.path),
        extraAppPrivateRoots = listOf(File(f.shared, "Android/data/pkg").path),
        allowLocalFiles = allowLocal,
    )

    @Test
    fun `downloads mode allows current workspace and authorized Download only and never App private root`() {
        val f = fixture()
        val p = BrowserLocalScopePolicy(scopeFor(f, downloadAuth = true))
        assertTrue(p.isAllowed(File(f.wsA, "index.html").path))
        assertTrue(p.isAllowed(File(f.downloads, "dl.html").path))

        assertFalse("其它工作区拒绝", p.isAllowed(File(f.wsB, "b.html").path))
        assertFalse("App 私有普通文件不再因位于 dataDir 而放行", p.isAllowed(File(f.appDir, "files/ordinary.txt").path))
        assertFalse("App 私有根目录本身不放行", p.isAllowed(f.appDir.path))
        assertFalse("DCIM 在 Downloads 档不放行", p.isAllowed(File(f.dcim, "cam.html").path))

        val noAuth = BrowserLocalScopePolicy(scopeFor(f, downloadAuth = false))
        assertTrue(noAuth.isAllowed(File(f.wsA, "index.html").path))
        assertFalse("未开所有文件访问授权时 Download 拒绝", noAuth.isAllowed(File(f.downloads, "dl.html").path))
    }

    @Test
    fun `Storage mode never opens secrets other workspaces or system roots and uses per-directory origins`() {
        val f = fixture()
        val s = scopeFor(f, mode = BrowserLocalScopeMode.Storage, downloadAuth = true)
        val p = BrowserLocalScopePolicy(s)
        val mapper = BrowserVirtualOriginMap(s, p)
        assertTrue(p.isAllowed(File(f.dcim, "cam.html").path))
        assertFalse(p.isAllowed(File(f.wsB, "b.html").path))
        assertFalse(p.isAllowed(File(f.appDir, "shared_prefs/prefs.xml").path))
        assertFalse(p.isAllowed(File(f.appDir, "files/home/.zcode/v2/cred").path))
        assertFalse(p.isAllowed("/proc/version"))
        assertFalse(p.isAllowed("/system/framework/framework.jar"))

        val dcimUrl = mapper.toVirtualUrl(File(f.dcim, "cam.html").path)!!
        val dcimHost = java.net.URI(dcimUrl).host
        assertTrue(BrowserVirtualOriginMap.isLocalVirtualHost(dcimHost))
        assertNotEquals(BrowserVirtualOriginMap.sharedStorageHost(f.shared.canonicalPath), dcimHost)
        assertFalse("整卷共享存储根不注册 sr host", mapper.isRegisteredVirtualHost(BrowserVirtualOriginMap.sharedStorageHost(f.shared.canonicalPath)))
        assertNotEquals("工作区 origin 与 DCIM origin 不同", mapper.currentWorkspaceHost(), dcimHost)
    }

    @Test
    fun `revoking Download authorization or disabling local binding invalidates old virtual URLs`() {
        val f = fixture()
        val authScope = scopeFor(f, downloadAuth = true)
        val authMap = BrowserVirtualOriginMap(authScope)
        val dlUrl = authMap.toVirtualUrl(File(f.downloads, "dl.html").path)!!
        val dlHost = java.net.URI(dlUrl).host!!
        assertEquals(File(f.downloads, "dl.html").canonicalPath, authMap.resolveVirtualUrl(dlUrl))

        // 撤销「所有文件访问」授权：新 scope 下 Download 策略拒绝，旧 dl- host 不再注册，旧 URL 解析为 null（拦截器因此回非 null 403/404）。
        val revokedScope = scopeFor(f, downloadAuth = false)
        val revokedPolicy = BrowserLocalScopePolicy(revokedScope)
        val revokedMap = BrowserVirtualOriginMap(revokedScope, revokedPolicy)
        assertFalse(revokedMap.isRegisteredVirtualHost(dlHost))
        assertNull(revokedMap.resolveVirtualUrl(dlUrl))
        assertNull(revokedMap.resolveVirtualParts("https", dlHost, "/dl.html"))
        assertFalse(revokedPolicy.isAllowed(File(f.downloads, "dl.html").path))

        // 桥 cwd 与 _meta 不一致导致 allowLocalFiles=false：连工作区和 Storage 下的文件也全部拒绝。
        val blockedScope = scopeFor(f, mode = BrowserLocalScopeMode.Storage, downloadAuth = true, allowLocal = false)
        val blockedPolicy = BrowserLocalScopePolicy(blockedScope)
        assertFalse(blockedPolicy.isAllowed(File(f.wsA, "index.html").path))
        assertFalse(blockedPolicy.isAllowed(File(f.dcim, "cam.html").path))
        assertFalse(blockedPolicy.isAllowed(File(f.downloads, "dl.html").path))
        assertNull(BrowserVirtualOriginMap(blockedScope, blockedPolicy).currentWorkspaceHost())

        // 软链从 Download 指进工作区：路径层按 canonical 真实目标算（工作区本身允许），但 dl- origin 绝不跨 rootKind 服务它；
        // 撤销 Download 授权后 dl- host 干脆不注册，一律解析为 null（拦截器回非 null 403/404）。
        Files.createSymbolicLink(File(f.downloads, "to-ws").toPath(), f.wsA.toPath())
        assertNull(revokedMap.resolveVirtualParts("https", dlHost, "/to-ws/index.html"))
        assertNull("有授权时 dl- 绑定也不得因软链把 Workspace 文件挂到 Download origin 下",
            authMap.resolveVirtualParts("https", dlHost, "/to-ws/index.html"))
        assertEquals(BrowserVirtualOriginMap.workspaceHost(f.wsA.canonicalPath),
            java.net.URI(authMap.toVirtualUrl(File(f.downloads, "to-ws/index.html").path)!!).host)
    }

    private fun assertEquals(expected: Any?, actual: Any?) = org.junit.Assert.assertEquals(expected, actual)
}
