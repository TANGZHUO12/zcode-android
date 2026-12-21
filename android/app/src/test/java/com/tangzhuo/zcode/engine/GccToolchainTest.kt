package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

/**
 * GCC 工具链稳定视图（GccToolchain，1.7.6）：files/gcc/current 指向当前版本、安装成功才切换，
 * 清理旧版本只删链接本身、绝不跟随 current 或其它软链。
 */
class GccToolchainTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private fun extract(version: String): (File) -> Boolean = { home ->
        val lib = File(home, "lib/gcc/aarch64-linux-android/16/libgcc.a")
        lib.parentFile?.mkdirs()
        lib.writeText("gcc-$version")
        File(home, "sysroot/include/stdio.h").apply { parentFile?.mkdirs(); writeText("$version") }
        true
    }

    @Test
    fun `prepareData installs once, writes the marker and makes files read-only`() {
        val files = temporary.newFolder("files")
        val version = "1111111111111111"
        var calls = 0
        val prepare: (File) -> Boolean = { home ->
            calls++
            extract(version)(home)
        }
        val first = GccToolchain.prepareData(files, version, prepare)
        assertNotNull(first)
        assertEquals(version, first!!.home.name)
        assertEquals(1, calls)
        assertTrue(File(first.home, ".installed").isFile)
        assertFalse(File(first.home, "lib/gcc/aarch64-linux-android/16/libgcc.a").canWrite())
        assertTrue(first.readOnlyFiles >= 2)

        // 已安装：不再解压，只重新核对只读。
        val second = GccToolchain.prepareData(files, version, prepare)
        assertNotNull(second)
        assertEquals(1, calls)
    }

    @Test
    fun `current is switched only by switchCurrent and is a relative link to the version directory`() {
        val files = temporary.newFolder("files")
        val version = "1111111111111111"
        val prepared = GccToolchain.prepareData(files, version, extract(version))!!
        val link = GccToolchain.currentLink(files)
        assertFalse(link.exists() || ToolchainLinks.isSymlink(link))
        assertTrue(GccToolchain.switchCurrent(files, prepared.home))
        assertTrue(ToolchainLinks.isSymlink(link))
        assertEquals(version, Files.readSymbolicLink(link.toPath()).toString())
        assertEquals(prepared.home.canonicalFile, link.canonicalFile)
    }

    @Test
    fun `upgrade switches current and cleanupOldVersions removes old versions but never follows current`() {
        val files = temporary.newFolder("files")
        val v1 = "1111111111111111"
        val v2 = "2222222222222222"
        val old = GccToolchain.prepareData(files, v1, extract(v1))!!
        assertTrue(GccToolchain.switchCurrent(files, old.home))
        val newer = GccToolchain.prepareData(files, v2, extract(v2))!!
        assertTrue(GccToolchain.switchCurrent(files, newer.home))
        assertEquals(v2, Files.readSymbolicLink(GccToolchain.currentLink(files).toPath()).toString())

        val root = File(files, "gcc")
        val removed = GccToolchain.cleanupOldVersions(root, v2)
        assertEquals(1, removed)
        assertFalse(old.home.exists())
        assertTrue(newer.home.isDirectory)
        assertTrue(ToolchainLinks.isSymlink(GccToolchain.currentLink(files)))
        assertEquals(newer.home.canonicalFile, GccToolchain.currentLink(files).canonicalFile)
    }

    @Test
    fun `cleanup deletes symlinks themselves and never enters their targets`() {
        val files = temporary.newFolder("files")
        val outside = temporary.newFolder("outside")
        File(outside, "keep.txt").writeText("keep")
        val v1 = "1111111111111111"
        val current = File(outside, "real-gcc").apply { mkdirs() }
        val root = File(files, "gcc").apply { mkdirs() }
        // 一个指到外面的旧版本软链 + 一个被误放在 files/gcc/current 的软链。
        Files.createSymbolicLink(File(root, "2222222222222222").toPath(), outside.toPath())
        Files.createSymbolicLink(File(root, "current").toPath(), current.toPath())
        GccToolchain.cleanupOldVersions(root, v1)
        assertFalse(File(root, "2222222222222222").exists() || ToolchainLinks.isSymlink(File(root, "2222222222222222")))
        assertTrue(ToolchainLinks.isSymlink(File(root, "current")))
        assertEquals("keep", File(outside, "keep.txt").readText())
        assertTrue(current.isDirectory)
    }

    @Test
    fun `failed extraction keeps old versions and current untouched`() {
        val files = temporary.newFolder("files")
        val v1 = "1111111111111111"
        val old = GccToolchain.prepareData(files, v1, extract(v1))!!
        assertTrue(GccToolchain.switchCurrent(files, old.home))

        val failed = GccToolchain.prepareData(files, "2222222222222222") { home ->
            File(home, "partial.txt").writeText("partial")
            false
        }
        assertNull(failed)
        assertFalse(File(files, "gcc/2222222222222222").exists())
        assertEquals(v1, Files.readSymbolicLink(GccToolchain.currentLink(files).toPath()).toString())
        assertTrue(old.home.isDirectory)
    }

    @Test
    fun `prepareData refuses a symlinked or non-directory files gcc root`() {
        val files = temporary.newFolder("files")
        val outside = temporary.newFolder("outside")
        Files.createSymbolicLink(File(files, "gcc").toPath(), outside.toPath())
        val throughSymlink = GccToolchain.prepareData(files, "1111111111111111", extract("1111111111111111"))
        assertNull(throughSymlink)
        assertFalse("不能沿 files/gcc 软链创建版本目录", File(outside, "1111111111111111").exists())
        assertEquals("不能沿软链写删外部内容", emptyList<String>(), outside.list()!!.toList())

        val files2 = temporary.newFolder("files2")
        File(files2, "gcc").writeText("keep-file")
        val throughFile = GccToolchain.prepareData(files2, "1111111111111111", extract("1111111111111111"))
        assertNull(throughFile)
        assertEquals("keep-file", File(files2, "gcc").readText())
    }

    @Test
    fun `prepareData fails and removes a fresh tree containing a symlink without chmodding its target`() {
        val files = temporary.newFolder("files")
        val outside = temporary.newFolder("outside")
        val external = File(outside, "external.txt").apply { writeText("x"); setWritable(true, false) }
        val failed = GccToolchain.prepareData(files, "1111111111111111") { home ->
            extract("1111111111111111")(home)
            Files.createSymbolicLink(File(home, "escape").toPath(), external.toPath())
            true
        }
        assertNull(failed)
        assertFalse(File(files, "gcc/1111111111111111").exists())
        assertTrue(external.canWrite())
        assertEquals("x", external.readText())
    }

    @Test
    fun `switchCurrent refuses to replace a plain directory at current`() {
        val files = temporary.newFolder("files")
        val version = "1111111111111111"
        val prepared = GccToolchain.prepareData(files, version, extract(version))!!
        val link = GccToolchain.currentLink(files).apply { mkdirs() }
        File(link, "keep.txt").writeText("keep")
        assertFalse(GccToolchain.switchCurrent(files, prepared.home))
        assertEquals("keep", File(link, "keep.txt").readText())
    }

    private fun activateOldState(files: File, version: String): File {
        val prepared = GccToolchain.prepareData(files, version, extract(version))!!
        assertTrue(GccToolchain.switchCurrent(files, prepared.home))
        assertTrue(GccToolchain.writeHomeMarker(files, prepared.home))
        return prepared.home
    }

    @Test
    fun `activate success switches current, writes marker and cleans old versions`() {
        val files = temporary.newFolder("files")
        val v1 = "1111111111111111"
        val v2 = "2222222222222222"
        val old = activateOldState(files, v1)
        val newer = GccToolchain.prepareData(files, v2, extract(v2))!!
        val activated = GccToolchain.activate(files, newer.home)
        assertNotNull(activated)
        assertEquals(newer.home.canonicalFile, GccToolchain.currentLink(files).canonicalFile)
        assertEquals(v2, Files.readSymbolicLink(GccToolchain.currentLink(files).toPath()).toString())
        assertEquals(newer.home.path + "\n", GccToolchain.homeMarker(files).readText())
        assertFalse(old.exists())
        assertTrue(newer.home.isDirectory)
    }

    @Test
    fun `extraction failure keeps old current and old marker intact`() {
        val files = temporary.newFolder("files")
        val v1 = "1111111111111111"
        val old = activateOldState(files, v1)
        val markerBefore = GccToolchain.homeMarker(files).readText()
        val failed = GccToolchain.prepareData(files, "2222222222222222") { home ->
            File(home, "partial.txt").writeText("partial")
            false
        }
        assertNull(failed)
        assertFalse(File(files, "gcc/2222222222222222").exists())
        assertEquals(v1, Files.readSymbolicLink(GccToolchain.currentLink(files).toPath()).toString())
        assertEquals(markerBefore, GccToolchain.homeMarker(files).readText())
        assertTrue(old.isDirectory)
    }

    @Test
    fun `current switch failure keeps old current and old marker, without writing new marker`() {
        val files = temporary.newFolder("files")
        val v1 = "1111111111111111"
        val old = activateOldState(files, v1)
        val markerBefore = GccToolchain.homeMarker(files).readText()
        val newer = GccToolchain.prepareData(files, "2222222222222222", extract("2222222222222222"))!!
        val failed = GccToolchain.activate(files, newer.home, switchCurrent = { _, _ -> false })
        assertNull(failed)
        assertEquals(v1, Files.readSymbolicLink(GccToolchain.currentLink(files).toPath()).toString())
        assertEquals(markerBefore, GccToolchain.homeMarker(files).readText())
        assertTrue(old.isDirectory)
        assertTrue(newer.home.isDirectory)
    }

    @Test
    fun `marker write failure rolls current back to old target and keeps old marker`() {
        val files = temporary.newFolder("files")
        val v1 = "1111111111111111"
        val old = activateOldState(files, v1)
        val markerBefore = GccToolchain.homeMarker(files).readText()
        val newer = GccToolchain.prepareData(files, "2222222222222222", extract("2222222222222222"))!!
        val failed = GccToolchain.activate(files, newer.home, writeMarker = { _, _ -> false })
        assertNull(failed)
        assertEquals(v1, Files.readSymbolicLink(GccToolchain.currentLink(files).toPath()).toString())
        assertEquals(old.canonicalFile, GccToolchain.currentLink(files).canonicalFile)
        assertEquals(markerBefore, GccToolchain.homeMarker(files).readText())
        assertTrue(old.isDirectory)
    }

    @Test
    fun `marker write failure on a fresh install removes the new current link`() {
        val files = temporary.newFolder("files")
        val version = "2222222222222222"
        val newer = GccToolchain.prepareData(files, version, extract(version))!!
        val failed = GccToolchain.activate(files, newer.home, writeMarker = { _, _ -> false })
        assertNull(failed)
        assertFalse(ToolchainLinks.isSymlink(GccToolchain.currentLink(files)))
        assertFalse(GccToolchain.currentLink(files).exists())
        assertFalse(GccToolchain.homeMarker(files).exists())
    }

    @Test
    fun `symlinked gcc-home marker is refused and marker failure rolls current back without touching target`() {
        val files = temporary.newFolder("files")
        val outside = temporary.newFolder("outside")
        val target = File(outside, "marker.txt").apply { writeText("outside\n") }
        val marker = GccToolchain.homeMarker(files)
        marker.parentFile?.mkdirs()
        Files.createSymbolicLink(marker.toPath(), target.toPath())

        val version = "2222222222222222"
        val newer = GccToolchain.prepareData(files, version, extract(version))!!
        assertFalse(GccToolchain.writeHomeMarker(files, newer.home))
        assertEquals("outside\n", target.readText())
        assertTrue(ToolchainLinks.isSymlink(marker))

        val failed = GccToolchain.activate(files, newer.home)
        assertNull(failed)
        assertFalse(ToolchainLinks.isSymlink(GccToolchain.currentLink(files)))
        assertFalse(GccToolchain.currentLink(files).exists())
        assertEquals("outside\n", target.readText())
    }
}
