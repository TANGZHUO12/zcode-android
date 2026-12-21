package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

/**
 * 工具链稳定视图小工具（ToolchainLinks，1.7.6）：唯一临时链接名、不删已有普通文件、
 * 只读化前拒绝任何软链（不能经软链 chmod 外部文件）。
 */
class ToolchainLinksTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun `replace uses a unique temp name and never deletes an existing regular temp-like file`() {
        val dir = temporary.newFolder("share")
        val link = File(dir, "current")
        val decoy = File(dir, ".current.tmp").apply { writeText("keep-me") }
        assertTrue(ToolchainLinks.replace(link, "v1"))
        assertEquals("v1", Files.readSymbolicLink(link.toPath()).toString())
        assertEquals("keep-me", decoy.readText())
        // 第二次替换（已有软链）也不能删 decoy，且临时文件不残留。
        assertTrue(ToolchainLinks.replace(link, "v2"))
        assertEquals("v2", Files.readSymbolicLink(link.toPath()).toString())
        assertEquals("keep-me", decoy.readText())
        val leftovers = dir.listFiles()!!.map { it.name }.filter { it != "current" && it != ".current.tmp" }
        assertEquals(emptyList<String>(), leftovers)
    }

    @Test
    fun `replace refuses a plain file or directory at the link path without deleting it`() {
        val dir = temporary.newFolder("share")
        val plain = File(dir, "current").apply { writeText("not-a-link") }
        assertFalse(ToolchainLinks.replace(plain, "v1"))
        assertEquals("not-a-link", plain.readText())
        val occupied = File(dir, "other").apply { mkdirs() }
        File(occupied, "x.txt").writeText("keep")
        assertFalse(ToolchainLinks.replace(occupied, "v1"))
        assertEquals("keep", File(occupied, "x.txt").readText())
    }

    @Test
    fun `makeFilesReadOnly rejects a symlink to an external file without chmodding it`() {
        val dir = temporary.newFolder("data")
        val outside = temporary.newFolder("outside")
        val secret = File(outside, "secret.txt").apply {
            writeText("secret")
            setWritable(true, false)
        }
        val normal = File(dir, "normal.txt").apply {
            writeText("normal")
            setWritable(true, false)
        }
        Files.createSymbolicLink(File(dir, "link.txt").toPath(), secret.toPath())

        val failure = runCatching { ToolchainLinks.makeFilesReadOnly(dir) }.exceptionOrNull()
        assertNotNull(failure)
        assertTrue(failure!!.message.orEmpty().contains("符号链接"))
        // 先在整棵树上检查再 chmod：发现软链时连普通文件都不会被改，更不会碰到外部文件。
        assertTrue(secret.canWrite())
        assertTrue(normal.canWrite())
        assertEquals("secret", secret.readText())
    }

    @Test
    fun `makeFilesReadOnly rejects a symlink to an external directory and does not enter it`() {
        val dir = temporary.newFolder("data")
        val outside = temporary.newFolder("outside")
        val externalFile = File(outside, "external.txt").apply {
            writeText("external")
            setWritable(true, false)
        }
        Files.createSymbolicLink(File(dir, "sub").toPath(), outside.toPath())

        val failure = runCatching { ToolchainLinks.makeFilesReadOnly(dir) }.exceptionOrNull()
        assertNotNull(failure)
        assertTrue(failure!!.message.orEmpty().contains("符号链接"))
        assertTrue(externalFile.canWrite())
        assertEquals("external", externalFile.readText())
    }

    @Test
    fun `makeFilesReadOnly works on a plain tree and skips keepWritable names`() {
        val dir = temporary.newFolder("data")
        val file = File(dir, "a/b.txt").apply { parentFile?.mkdirs(); writeText("a"); setWritable(true, false) }
        val marker = File(dir, ".installed").apply { writeText("v"); setWritable(true, false) }
        val count = ToolchainLinks.makeFilesReadOnly(dir, setOf(".installed"))
        assertEquals(1, count)
        assertFalse(file.canWrite())
        assertTrue(marker.canWrite())
    }
}
