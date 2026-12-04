package com.tangzhuo.zcode.ui.panel

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/** 内置浏览器能看哪些本地文件：和引擎里护栏的范围一致。 */
class BrowserLocalAccessTest {
    @get:Rule
    val tmp = TemporaryFolder()

    @Test
    fun `files inside the allowed folders can be opened and nothing else`() {
        val home = tmp.newFolder("home").canonicalPath
        val downloads = tmp.newFolder("Download").canonicalPath
        val other = tmp.newFolder("DCIM").canonicalPath
        val roots = listOf(home, downloads)
        assertTrue(allowsLocalPath(File(home, "ws/a/index.html").path, false, roots))
        assertTrue(allowsLocalPath(File(downloads, "page.html").path, false, roots))
        assertTrue(allowsLocalPath(home, false, roots))
        // 别处的、用 .. 钻回来的、空的：都不行。
        assertFalse(allowsLocalPath(File(other, "a.html").path, false, roots))
        assertFalse(allowsLocalPath(home + "/../DCIM/a.html", false, roots))
        assertFalse(allowsLocalPath("", false, roots))
        // 前缀长得像也不算（home-evil 不是 home 的下面）。
        assertFalse(allowsLocalPath(home + "-evil/a.html", false, roots))
    }

    @Test
    fun `the whole storage scope has no limit and no roots means nothing local`() {
        assertTrue(allowsLocalPath("/storage/emulated/0/DCIM/a.html", true, emptyList()))
        assertFalse(allowsLocalPath("/data/local/tmp/a.html", false, emptyList()))
    }
}
