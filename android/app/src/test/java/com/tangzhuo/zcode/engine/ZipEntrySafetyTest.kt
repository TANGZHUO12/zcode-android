package com.tangzhuo.zcode.engine

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.nio.file.Files

/** Counterexamples for PythonHost zip extraction prefix-with-separator and canonical symlink escapes. */
class ZipEntrySafetyTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun `sibling prefix escape and traversal are rejected while normal children pass`() {
        val parent = temporary.newFolder("chaquopy-ext")
        val site = java.io.File(parent, "site").apply { mkdirs() }
        val siteEvil = java.io.File(parent, "site-evil").apply { mkdirs() }

        assertTrue(ZipEntrySafety.isInsideDirectory(site, "pkg/mod.py"))
        assertTrue(ZipEntrySafety.isInsideDirectory(site, "pkg"))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, "../site-evil/escape.py"))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, "pkg/../../site-evil/escape.py"))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, ".."))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, "."))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, "./"))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, ""))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, "/tmp/absolute-escape"))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, "..\\site-evil\\win.py"))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, "bad\u0000name"))

        // Even if the sibling directory already exists on disk, canonical check must still reject.
        java.io.File(siteEvil, "escape.py").writeText("outside")
        assertFalse(ZipEntrySafety.isInsideDirectory(site, "../site-evil/escape.py"))
    }

    @Test
    fun `symlink inside target pointing outside is rejected for existing and not-yet-existing child`() {
        val parent = temporary.newFolder("app-files")
        val site = java.io.File(parent, "site").apply { mkdirs() }
        val outside = temporary.newFolder("outside-dir")
        val link = java.io.File(site, "link")
        Files.createSymbolicLink(link.toPath(), outside.toPath())

        assertFalse(ZipEntrySafety.isInsideDirectory(site, "link"))
        assertFalse(ZipEntrySafety.isInsideDirectory(site, "link/new-file.txt"))
        assertTrue(ZipEntrySafety.isInsideDirectory(site, "normal/new-file.txt"))
    }
}
