package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

/**
 * 设备端解压 glibc 头（GlibcInclude）：解压目标路径、标记防重复、失败不影响另一套 / 不抛出、自检。
 * 不在单测里解真的 16 MB tar.xz：解压器由测试注入，只摆出几个关键头和一对只差大小写的文件。
 */
class GlibcIncludeTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val headers = listOf(
        "stdio.h",
        "aarch64-linux-gnu/asm/errno.h",
        "linux/netfilter/xt_CONNMARK.h",
        "linux/netfilter/xt_connmark.h",
    )

    private fun writeTree(dir: File) {
        dir.mkdirs()
        for (rel in headers) {
            val file = File(dir, rel)
            file.parentFile?.mkdirs()
            file.writeText("// $rel\n")
        }
    }

    /** 与 manifest file_count（GlibcInclude 内部 expected 1355/1444）一致；installSuite 会在 staging 里核对总数。 */
    private fun expectedCount(suite: String): Int = when (suite) {
        "231" -> 1355
        "241" -> 1444
        else -> headers.size
    }

    private fun writeFullTree(suite: String, dir: File) {
        writeTree(dir)
        val target = expectedCount(suite)
        // CASE_PAIR 在大小写不敏感 APFS 上只占一个物理 inode，按实际物理普通文件数补足（不依赖文件系统大小写敏感性）。
        var existing = java.nio.file.Files.walk(dir.toPath()).use { s ->
            s.filter { java.nio.file.Files.isRegularFile(it, java.nio.file.LinkOption.NOFOLLOW_LINKS) }.count().toInt()
        }
        var i = 0
        while (existing < target) {
            val f = File(dir, "extra/h_${i.toString().padStart(4, '0')}.h")
            f.parentFile?.mkdirs()
            f.writeText("// extra $i\n")
            existing++
            i++
        }
    }

    private fun writeArchives(engineDir: File) {
        for (suite in GlibcInclude.SUITES) {
            val archive = GlibcInclude.archive(engineDir, suite)
            archive.parentFile?.mkdirs()
            archive.writeText("fake tar.xz for $suite")
        }
    }

    @Test
    fun `glibc headers unpack to engineDir glibc-include 231 and 241`() {
        val engineDir = temporary.root
        writeArchives(engineDir)
        val calls = mutableListOf<Pair<String, String>>()
        GlibcInclude.installSuites(engineDir, extract = { suite, archive, dir ->
            calls += archive.path to dir.path
            writeFullTree(suite, dir)
            true
        })
        assertEquals(
            listOf(
                File(engineDir, "glibc-include/231.tar.xz").path,
                File(engineDir, "glibc-include/241.tar.xz").path,
            ),
            calls.map { it.first },
        )
        // 解压目标必须是同父目录下的 staging，而不是直接写正式目录。
        for (targetPath in calls.map { it.second }) {
            val target = File(targetPath)
            assertEquals(File(engineDir, "glibc-include").path, target.parentFile?.path)
            assertTrue("解压目标必须是 staging：${target.name}", target.name.startsWith(".staging-glibc-"))
        }
        for (suite in listOf("231", "241")) {
            val dir = File(engineDir, "glibc-include/$suite")
            assertTrue(dir.isDirectory)
            assertTrue(File(dir, "stdio.h").isFile)
            assertTrue(File(dir, "aarch64-linux-gnu/asm/errno.h").isFile)
            assertTrue(File(dir, ".installed").isFile)
            // 解开的东西不能有执行位，而且设成只读
            assertFalse(File(dir, "stdio.h").canExecute())
            assertFalse(File(dir, "stdio.h").canWrite())
        }
        assertTrue(File(engineDir, "glibc-include").listFiles().orEmpty().none { it.name.startsWith(".staging-") })
        assertEquals(File(engineDir, "glibc-include/231/.installed").path, GlibcInclude.marker(engineDir, "231").path)
        assertEquals(listOf("231", "241"), GlibcInclude.SUITES)
    }

    @Test
    fun `the installed marker prevents extracting the same suite twice`() {
        val engineDir = temporary.root
        writeArchives(engineDir)
        var calls = 0
        val extract: (String, File, File) -> Boolean = { suite, _, dir ->
            calls++
            writeFullTree(suite, dir)
            true
        }
        GlibcInclude.installSuites(engineDir, extract = extract)
        assertEquals(2, calls)
        // 每次引擎启动都会再调 install：有标记就一套都不再解
        GlibcInclude.installSuites(engineDir, extract = extract)
        assertEquals(2, calls)
        // 单独解一套也认同一个标记，不该再调解压器
        assertTrue(GlibcInclude.installSuite(engineDir, "231", extract = { _, _ -> error("must not extract") }))
    }

    @Test
    fun `an extraction failure is logged and does not block the other suite or throw`() {
        val engineDir = temporary.root
        writeArchives(engineDir)
        val logs = mutableListOf<String>()
        GlibcInclude.installSuites(
            engineDir,
            extract = { suite, _, dir ->
                if (suite == "231") {
                    // 模拟 tar 中途失败：staging 里留了个半截文件，返回 false
                    File(dir, "partial.h").apply {
                        parentFile?.mkdirs()
                        writeText("x")
                    }
                    false
                } else {
                    writeFullTree(suite, dir)
                    true
                }
            },
            log = { message, _ -> logs += message },
        )
        assertFalse(GlibcInclude.marker(engineDir, "231").exists())
        assertFalse(GlibcInclude.suiteDir(engineDir, "231").exists())
        assertTrue(File(engineDir, "glibc-include").listFiles().orEmpty().none { it.name.startsWith(".staging-") })
        assertTrue(GlibcInclude.marker(engineDir, "241").isFile)
        assertTrue(logs.toString(), logs.any { "231" in it && "unpacking" in it })
    }

    @Test
    fun `an extractor that throws is swallowed too`() {
        val engineDir = temporary.root
        writeArchives(engineDir)
        val logs = mutableListOf<String>()
        GlibcInclude.installSuites(
            engineDir,
            suites = listOf("231"),
            extract = { _, _, _ -> throw IllegalStateException("xz missing") },
            log = { message, error -> logs += "$message ${error?.message ?: ""}" },
        )
        assertFalse(GlibcInclude.marker(engineDir, "231").exists())
        assertTrue(logs.toString(), logs.any { "xz missing" in it || "unpacking" in it })
    }

    @Test
    fun `self check reports missing headers, case pairs and symlinks without deleting anything`() {
        val dir = temporary.newFolder("231")
        writeTree(dir)
        assertEquals(emptyList<String>(), GlibcInclude.selfCheck(dir).problems)
        // 两套里只差大小写的一对路径要钉住
        assertEquals(
            listOf("linux/netfilter/xt_CONNMARK.h", "linux/netfilter/xt_connmark.h"),
            GlibcInclude.CASE_PAIR,
        )

        File(dir, "stdio.h").delete()
        assertTrue(GlibcInclude.selfCheck(dir).problems.any { "stdio.h" in it })

        val link = File(dir, "link.h")
        Files.createSymbolicLink(link.toPath(), File(dir, "aarch64-linux-gnu/asm/errno.h").toPath())
        val linked = GlibcInclude.selfCheck(dir)
        assertTrue(linked.problems.toString(), linked.problems.any { "symlink" in it && "link.h" in it })
        assertTrue(Files.isSymbolicLink(link.toPath())) // 自检不删东西
        link.delete()

        File(dir, "linux/netfilter").deleteRecursively()
        assertTrue(GlibcInclude.selfCheck(dir).problems.any { "case-sensitive" in it })
    }
}
