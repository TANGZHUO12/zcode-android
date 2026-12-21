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
 * CMake 运行时安装器（CmakeToolchain，1.7.6）：版本目录、稳定软链切换、升级只在成功后切换、只读与失败保留旧版本。
 * 不依赖设备：用 TemporaryFolder 摆一个假的 files/，替换解压步骤；软链在开发机 JVM 上真实创建。
 */
class CmakeToolchainTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private fun makeRuntime(files: File, version: String, marker: String = version): File {
        val dir = File(files, "cmake/$version")
        val filesToWrite = listOf(
            "share/cmake-4.5/Modules/CMake.cmake",
            "share/cmake-4.5/Templates/CMakeLists.txt",
            "share/zcode-cmake/zcode-toolchain.cmake",
            "share/zcode-cmake/Platform/ZCode.cmake",
            "share/zcode-cmake/ZCodeHelpers.cmake",
            "share/zcode-cmake/android-prefix/include/android/api-level.h",
            "doc/cmake-4.5/LICENSE.rst",
        )
        for (relative in filesToWrite) {
            val file = File(dir, relative)
            file.parentFile?.mkdirs()
            file.writeText("$marker:$relative\n")
        }
        return dir
    }

    private fun linkTargets(files: File): Map<String, String> =
        mapOf(
            "cmake-4.5" to Files.readSymbolicLink(File(files, "share/cmake-4.5").toPath()).toString(),
            "zcode-cmake" to Files.readSymbolicLink(File(files, "share/zcode-cmake").toPath()).toString(),
        )

    @Test
    fun `version directory is the first sixteen hex digits of the asset sha256`() {
        assertEquals("0123456789abcdef", CmakeToolchain.versionDir("0123456789abcdef0123456789abcdef\n"))
        assertEquals("abcdef0123456789", CmakeToolchain.versionDir("  abcdef0123456789ffff\n"))
        assertEquals("short", CmakeToolchain.versionDir(" short \n"))
    }

    @Test
    fun `stable link targets are relative and point at the versioned runtime`() {
        val version = "0123456789abcdef"
        assertEquals("../cmake/$version/share/cmake-4.5", CmakeToolchain.stableLinkTarget(version, "cmake-4.5"))
        assertEquals("../cmake/$version/share/zcode-cmake", CmakeToolchain.stableLinkTarget(version, "zcode-cmake"))
        assertNull(CmakeToolchain.stableLinkTarget(version, "other"))
        val links = CmakeToolchain.stableLinks(File("/app/files"), version)
        assertEquals(
            mapOf(
                File("/app/files/share/cmake-4.5") to "../cmake/$version/share/cmake-4.5",
                File("/app/files/share/zcode-cmake") to "../cmake/$version/share/zcode-cmake",
            ),
            links,
        )
    }

    @Test
    fun `installing a runtime makes files read-only, switches both links and writes the stable home marker`() {
        val files = temporary.newFolder("files")
        val version = "0123456789abcdef"
        val runtime = makeRuntime(files, version)
        val installed = CmakeToolchain.prepareRuntime(files, version) { runtime }
        assertNotNull(installed)
        assertEquals(runtime.canonicalFile, installed!!.canonicalFile)
        // 所有数据文件都设成只读（.installed 标记由 installAssetZip 写，不在这个夹具里）。
        for (relative in listOf(
            "share/cmake-4.5/Modules/CMake.cmake",
            "share/zcode-cmake/zcode-toolchain.cmake",
            "share/zcode-cmake/Platform/ZCode.cmake",
            "share/zcode-cmake/ZCodeHelpers.cmake",
            "share/zcode-cmake/android-prefix/include/android/api-level.h",
            "doc/cmake-4.5/LICENSE.rst",
        )) {
            assertFalse(relative, File(runtime, relative).canWrite())
        }
        assertEquals(
            mapOf(
                "cmake-4.5" to "../cmake/$version/share/cmake-4.5",
                "zcode-cmake" to "../cmake/$version/share/zcode-cmake",
            ),
            linkTargets(files),
        )
        assertEquals(File(runtime, "share/cmake-4.5").canonicalFile, File(files, "share/cmake-4.5").canonicalFile)
        assertEquals(File(runtime, "share/zcode-cmake").canonicalFile, File(files, "share/zcode-cmake").canonicalFile)
        // files/run/cmake-home 写的是稳定视图，不是版本目录；旧工程缓存里的稳定路径不会因升级失效。
        assertEquals(File(files, "share/cmake-4.5").path + "\n", File(files, "run/cmake-home").readText())
        assertEquals(CmakeToolchain.homeMarkerText(files), File(files, "run/cmake-home").readText())
        assertFalse(File(files, "run/cmake-home").readText().contains(version))
    }

    @Test
    fun `upgrade switches only after the new runtime is complete and then removes the old version`() {
        val files = temporary.newFolder("files")
        val oldVersion = "1111111111111111"
        val newVersion = "2222222222222222"
        val oldRuntime = makeRuntime(files, oldVersion)
        assertNotNull(CmakeToolchain.prepareRuntime(files, oldVersion) { oldRuntime })

        // 新的版本残缺（缺 Platform/ZCode.cmake）：不切换，旧链接和旧目录都保留。
        val broken = makeRuntime(files, newVersion)
        File(broken, "share/zcode-cmake/Platform/ZCode.cmake").delete()
        assertNull(CmakeToolchain.prepareRuntime(files, newVersion) { broken })
        assertEquals(oldVersion, linkTargets(files).getValue("cmake-4.5").substringAfterLast("cmake/").substringBefore("/"))
        assertTrue(File(files, "share/cmake-4.5").canonicalFile == File(oldRuntime, "share/cmake-4.5").canonicalFile)
        assertTrue(oldRuntime.isDirectory)

        // 补齐后升级：切换两条软链，清理旧版本，cmake-home 仍是稳定路径。
        val updated = makeRuntime(files, newVersion, marker = "v2")
        assertNotNull(CmakeToolchain.prepareRuntime(files, newVersion) { updated })
        assertEquals(newVersion, linkTargets(files).getValue("cmake-4.5").substringAfterLast("cmake/").substringBefore("/"))
        assertEquals(File(updated, "share/zcode-cmake").canonicalFile, File(files, "share/zcode-cmake").canonicalFile)
        assertFalse(oldRuntime.exists())
        assertTrue(File(updated, "share/cmake-4.5/Modules/CMake.cmake").isFile)
        assertEquals(File(files, "share/cmake-4.5").path + "\n", File(files, "run/cmake-home").readText())
    }

    @Test
    fun `layout failure removes the incomplete new version so the next start retries and old links stay`() {
        val files = temporary.newFolder("files")
        val oldVersion = "1111111111111111"
        val newVersion = "2222222222222222"
        val oldRuntime = makeRuntime(files, oldVersion)
        assertNotNull(CmakeToolchain.prepareRuntime(files, oldVersion) { oldRuntime })
        val oldTargets = linkTargets(files)

        // 模拟 installAssetZip 已经写好 .installed、但解出来的内容残缺：校验失败必须删掉新版本和标记，否则
        // 下次启动 installAssetZip 看到 .installed 会跳过解压，永远重试不了。
        val broken = makeRuntime(files, newVersion)
        File(broken, ".installed").writeText(newVersion)
        File(broken, "share/zcode-cmake/Platform/ZCode.cmake").delete()
        assertNull(CmakeToolchain.prepareRuntime(files, newVersion) { broken })
        assertFalse("不完整的新版本目录应被清理：$broken", broken.exists())
        assertEquals("旧链接必须保持原样", oldTargets, linkTargets(files))
        assertTrue(oldRuntime.isDirectory)

        // 下次启动内容完整：重新走同一版本成功切换。
        val fixed = makeRuntime(files, newVersion, marker = "v2")
        assertNotNull(CmakeToolchain.prepareRuntime(files, newVersion) { fixed })
        assertEquals(newVersion, linkTargets(files).getValue("cmake-4.5").substringAfterLast("cmake/").substringBefore("/"))
        assertFalse(oldRuntime.exists())
    }

    @Test
    fun `second stable link failure rolls back the first link`() {
        // 已有旧版本 v1：升级 v2 时第一条（cmake-4.5）成功、第二条（zcode-cmake）失败，第一条要回滚到 v1。
        val files = temporary.newFolder("files")
        val oldVersion = "1111111111111111"
        val newVersion = "2222222222222222"
        val oldRuntime = makeRuntime(files, oldVersion)
        assertNotNull(CmakeToolchain.prepareRuntime(files, oldVersion) { oldRuntime })
        val oldTargets = linkTargets(files)
        val newRuntime = makeRuntime(files, newVersion)
        val failed = CmakeToolchain.prepareRuntime(files, newVersion, { newRuntime }) { link, target ->
            if (link.name == "zcode-cmake") false else ToolchainLinks.replace(link, target)
        }
        assertNull(failed)
        assertEquals(oldTargets, linkTargets(files))
        assertTrue(oldRuntime.isDirectory)

        // 全新安装（原来没有链接）第一条成功、第二条失败：第一条新建的链接也要删掉，不留半套稳定视图。
        val files2 = temporary.newFolder("files2")
        val version = "0123456789abcdef"
        val runtime = makeRuntime(files2, version)
        val failedFresh = CmakeToolchain.prepareRuntime(files2, version, { runtime }) { link, target ->
            if (link.name == "zcode-cmake") false else ToolchainLinks.replace(link, target)
        }
        assertNull(failedFresh)
        assertFalse(ToolchainLinks.isSymlink(File(files2, "share/cmake-4.5")))
        assertFalse(ToolchainLinks.isSymlink(File(files2, "share/zcode-cmake")))
        assertFalse(File(files2, "run/cmake-home").exists())
    }

    @Test
    fun `a failed provider keeps the old links, old runtime and marker unchanged`() {
        val files = temporary.newFolder("files")
        val oldVersion = "1111111111111111"
        val oldRuntime = makeRuntime(files, oldVersion)
        assertNotNull(CmakeToolchain.prepareRuntime(files, oldVersion) { oldRuntime })
        val before = linkTargets(files)

        assertNull(CmakeToolchain.prepareRuntime(files, "2222222222222222") { throw IllegalStateException("zip broken") })
        assertEquals(before, linkTargets(files))
        assertTrue(oldRuntime.isDirectory)
        assertEquals(File(files, "share/cmake-4.5").path + "\n", File(files, "run/cmake-home").readText())
    }

    @Test
    fun `symlinked stable directories and existing non-symlink links are refused`() {
        val files = temporary.newFolder("files")
        val outside = temporary.newFolder("outside")
        Files.createSymbolicLink(File(files, "share").toPath(), outside.toPath())
        val version = "0123456789abcdef"
        assertNull(CmakeToolchain.prepareRuntime(files, version) { makeRuntime(files, version) })
        assertEquals(emptyList<String>(), outside.list()!!.toList())

        // 已有普通目录占着 files/share/cmake-4.5：不删它，也不覆盖。
        val files2 = temporary.newFolder("files2")
        val realRuntime = makeRuntime(files2, version)
        val occupied = File(files2, "share/cmake-4.5").apply { mkdirs() }
        File(occupied, "keep.txt").writeText("keep")
        assertNull(CmakeToolchain.prepareRuntime(files2, version) { realRuntime })
        assertEquals("keep", File(occupied, "keep.txt").readText())
    }

    @Test
    fun `layout problems name missing files and report healthy runtimes cleanly`() {
        val files = temporary.newFolder("files")
        val runtime = makeRuntime(files, "0123456789abcdef")
        assertEquals(emptyList<String>(), CmakeToolchain.layoutProblems(runtime))
        File(runtime, "share/zcode-cmake/ZCodeHelpers.cmake").delete()
        assertTrue(CmakeToolchain.layoutProblems(runtime).any { "ZCodeHelpers.cmake" in it })
    }

    @Test
    fun `missing android api-level header fails layout and keeps previous stable links`() {
        val files = temporary.newFolder("files")
        val oldVersion = "1111111111111111"
        val newVersion = "2222222222222222"
        val oldRuntime = makeRuntime(files, oldVersion)
        assertNotNull(CmakeToolchain.prepareRuntime(files, oldVersion) { oldRuntime })
        val oldTargets = linkTargets(files)

        val broken = makeRuntime(files, newVersion)
        val apiLevel = File(broken, "share/zcode-cmake/android-prefix/include/android/api-level.h")
        assertTrue(apiLevel.isFile)
        apiLevel.delete()
        assertTrue(CmakeToolchain.layoutProblems(broken).any { "api-level.h" in it })
        assertNull(CmakeToolchain.prepareRuntime(files, newVersion) { broken })
        assertEquals(oldTargets, linkTargets(files))
        assertFalse("残缺的新版本必须清理掉以便下次重试：$broken", broken.exists())
        assertTrue(oldRuntime.isDirectory)
    }
}
