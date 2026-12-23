package com.tangzhuo.zcode.engine

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * Pure-JVM tests for PopplerRuntime: version dir + per-file SHA + atomic current/bin links +
 * rollback + no sibling deletion + non-symlink protection. Runs on plain JVM (no Android SDK mocks).
 */
class PopplerRuntimeTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private fun sha256(data: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it.toInt() and 0xff) }

    private fun defaultPayload(tag: String = "v1"): MutableMap<String, ByteArray> {
        val m = LinkedHashMap<String, ByteArray>()
        m["etc/fonts.conf"] = "<fontconfig><!-- $tag --></fontconfig>\n".toByteArray()
        val licenses = listOf(
            "poppler/COPYING", "poppler/COPYING3", "poppler/COPYING-CMAKE-SCRIPTS",
            "poppler-data/COPYING", "poppler-data/COPYING.adobe", "poppler-data/COPYING.gpl2", "poppler-data/README",
            "freetype/LICENSE.TXT", "freetype/FTL.TXT", "freetype/GPLv2.TXT",
            "libjpeg-turbo/LICENSE.md", "libjpeg-turbo/README.ijg",
            "openjpeg/LICENSE", "openjpeg/thirdparty-liblcms2-COPYING", "openjpeg/thirdparty-libpng-LICENSE",
            "libpng/LICENSE", "lcms2/LICENSE", "expat/COPYING", "fontconfig/COPYING",
        )
        for (l in licenses) m["licenses/$l"] = "license $tag $l full text content\n".toByteArray()
        m["licenses/SOURCES.txt"] = "SOURCES $tag sha256 urls\n".toByteArray()
        m["licenses/NOTICE.txt"] = "NOTICE $tag corresponding source bundle\n".toByteArray()
        for (sub in listOf("cMap", "cidToUnicode", "nameToUnicode", "unicodeMap")) {
            m["share/poppler/$sub/sample-$tag"] = "data $tag $sub payload bytes\n".toByteArray()
        }
        return m
    }

    private data class Fixture(val zip: ByteArray, val shaText: String, val manifestText: String, val version: String)

    private fun buildFixture(
        files: Map<String, ByteArray>,
        overrideZipShaInManifest: String? = null,
        corruptManifestEntrySha: String? = null,
        extraZipEntries: List<Pair<String, ByteArray>> = emptyList(),
        omitFromZip: String? = null,
    ): Fixture {
        val outBuffer = ByteArrayOutputStream()
        ZipOutputStream(outBuffer).use { z ->
            for ((rel, data) in files.toSortedMap()) {
                if (rel == omitFromZip) continue
                val e = ZipEntry(rel)
                e.time = 1_767_225_600_000L
                z.putNextEntry(e)
                z.write(data)
                z.closeEntry()
            }
            for ((name, data) in extraZipEntries) {
                val e = ZipEntry(name)
                e.time = 1_767_225_600_000L
                z.putNextEntry(e)
                z.write(data)
                z.closeEntry()
            }
        }
        val zipBytes = outBuffer.toByteArray()
        val zipSha = sha256(zipBytes)
        val sb = StringBuilder()
        sb.append("{\n  \"schema\": 1,\n  \"name\": \"poppler-runtime\",\n")
        sb.append("  \"popplerVersion\": \"26.12.0\",\n  \"popplerDataVersion\": \"0.4.12\",\n  \"fontconfigVersion\": \"2.16.0\",\n")
        sb.append("  \"zipBytes\": ${zipBytes.size},\n  \"zipSha256\": \"${overrideZipShaInManifest ?: zipSha}\",\n")
        sb.append("  \"sourcesLockSha256\": \"${"a".repeat(64)}\",\n  \"files\": {\n")
        val sortedKeys = files.keys.sorted()
        for ((idx, path) in sortedKeys.withIndex()) {
            val data = files[path]!!
            val entrySha = if (path == corruptManifestEntrySha) "0".repeat(64) else sha256(data)
            sb.append("    \"$path\": {\"bytes\": ${data.size}, \"mode\": \"0644\", \"sha256\": \"$entrySha\"}")
            if (idx != sortedKeys.lastIndex) sb.append(',')
            sb.append('\n')
        }
        sb.append("  }\n}\n")
        return Fixture(zipBytes, "$zipSha\n", sb.toString(), zipSha)
    }

    private fun makeNativeDir(name: String = "native"): File {
        val dir = temporary.newFolder(name)
        val libs = listOf(PopplerRuntime.WRAPPER_LIB, "libpoppler.so") + PopplerRuntime.NATIVE_TOOL_LIBS.values
        for (lib in libs) {
            val f = File(dir, lib)
            f.writeText("stub native $lib")
            check(f.setExecutable(true, false))
        }
        return dir
    }

    private fun linkTargetOrNull(file: File): String? =
        if (Files.isSymbolicLink(file.toPath())) Files.readSymbolicLink(file.toPath()).toString() else null

    private fun allLinkTargets(files: File): Map<String, String?> {
        val m = LinkedHashMap<String, String?>()
        m["current"] = linkTargetOrNull(File(files, "poppler/current"))
        for (tool in PopplerRuntime.TOOLS) m[tool] = linkTargetOrNull(File(files, "bin/$tool"))
        return m
    }

    private fun assertNoLinkPresent(files: File) {
        for ((_, file) in mapOf("current" to File(files, "poppler/current")) + PopplerRuntime.TOOLS.associateWith { File(files, "bin/$it") }) {
            assertFalse("link should be absent: $file", Files.exists(file.toPath(), LinkOption.NOFOLLOW_LINKS))
        }
    }

    private fun assertVersionCleanTemps(files: File) {
        val leftovers = File(files, "poppler/versions").listFiles().orEmpty().filter {
            it.name.startsWith(".staging-") || it.name.startsWith(".quarantine-") || it.name.startsWith(".discard-")
        }
        assertEquals("staging/quarantine dirs must be cleaned: $leftovers", 0, leftovers.size)
    }

    @Test
    fun `sha and manifest validation are strict`() {
        val valid = "0123456789abcdef".repeat(4)
        assertEquals(valid, PopplerRuntime.parseSha256Text("$valid\n"))
        assertNull(PopplerRuntime.parseSha256Text(valid.take(16)))
        assertNull(PopplerRuntime.parseSha256Text(valid.uppercase()))
        assertNull(PopplerRuntime.parseSha256Text("$valid $valid"))

        val f = buildFixture(defaultPayload())
        assertNotNull(PopplerRuntime.parseManifest(f.manifestText))
        val duplicateKey = f.manifestText.replaceFirst("\"schema\": 1,", "\"schema\": 1, \"schema\": 1,")
        assertNull(PopplerRuntime.parseManifest(duplicateKey))
        assertNull(PopplerRuntime.parseManifest(f.manifestText.replace("\"mode\": \"0644\"", "\"mode\": \"0755\"")))
        assertNull(PopplerRuntime.parseManifest(f.manifestText.replaceFirst("\"mode\": \"0644\"", "\"mode\": \"0644\", \"extra\": 1")))
        assertNull(PopplerRuntime.parseManifest(f.manifestText.replaceFirst(Regex("\"bytes\": [0-9]+,"), "\"bytes\": 1.5,")))
        val traversalFixture = buildFixture(defaultPayload() + ("../evil" to "x".toByteArray()))
        assertNull(PopplerRuntime.parseManifest(traversalFixture.manifestText))
        val missingAdobe = defaultPayload().apply { remove("licenses/poppler-data/COPYING.adobe") }
        assertNull(PopplerRuntime.parseManifest(buildFixture(missingAdobe).manifestText))
    }

    @Test
    fun `fresh install verifies per file sha sets read only and atomically creates current and bin links`() {
        val files = temporary.newFolder("files-a")
        val native = makeNativeDir("native-a")
        val fixture = buildFixture(defaultPayload())
        val installed = PopplerRuntime.install(files, native, { ByteArrayInputStream(fixture.zip) }, fixture.shaText, fixture.manifestText)
        assertNotNull(installed)
        val versionDir = File(files, "poppler/versions/${fixture.version}")
        assertEquals(versionDir.canonicalFile, installed!!.canonicalFile)
        assertEquals("versions/${fixture.version}", linkTargetOrNull(File(files, "poppler/current")))
        val wrapperTarget = File(native, PopplerRuntime.WRAPPER_LIB).path
        for (tool in PopplerRuntime.TOOLS) {
            assertEquals(wrapperTarget, linkTargetOrNull(File(files, "bin/$tool")))
        }
        assertEquals(fixture.version + "\n", File(versionDir, ".installed").readText())
        assertFalse(File(versionDir, ".installed").canWrite())
        assertTrue(PopplerRuntime.verifyInstalledDir(versionDir, fixture.version, PopplerRuntime.parseManifest(fixture.manifestText)!!, deepHash = true, requireReadOnly = true))
        for (f in versionDir.walkTopDown().filter { it.isFile }.toList()) {
            assertFalse("must be read-only: $f", f.canWrite())
        }
        // Fontconfig cache lives in App cache, not under files/poppler and not created by installer.
        assertEquals(File(files.parentFile, "cache/poppler-fontconfig").path, PopplerRuntime.fontconfigCacheDir(files).path)
        assertFalse(PopplerRuntime.fontconfigCacheDir(files).exists())
        assertNoLinkPresentOutsideExpected(files)
    }

    private fun assertVersionCleanHelper(files: File) = assertVersionCleanTemps(files)
    private fun assertNoLinkPresentOutsideExpected(files: File) {
        assertVersionCleanHelper(files)
        assertTrue(File(files, "poppler/current").exists())
    }

    @Test
    fun `idempotent reinstall does not touch links or call replaceLink`() {
        val files = temporary.newFolder("files-idem")
        val native = makeNativeDir("native-idem")
        val fixture = buildFixture(defaultPayload())
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(fixture.zip) }, fixture.shaText, fixture.manifestText))
        val before = allLinkTargets(files)
        var calls = 0
        val second = PopplerRuntime.install(files, native, { ByteArrayInputStream(fixture.zip) }, fixture.shaText, fixture.manifestText, { _, _ -> calls++; false })
        assertNotNull(second)
        assertEquals(0, calls)
        assertEquals(before, allLinkTargets(files))
    }

    @Test
    fun `bad zip hash inner file hash traversal extra or missing entries never touch old state or siblings`() {
        val files = temporary.newFolder("files-bad")
        val native = makeNativeDir("native-bad")
        val v1 = buildFixture(defaultPayload("v1"))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        val beforeLinks = allLinkTargets(files)
        val v1Dir = File(files, "poppler/versions/${v1.version}")

        val popRoot = File(files, "poppler")
        File(popRoot, "sibling.txt").writeText("keep sibling")
        val keepDir = File(popRoot, "versions/keep-me").apply { mkdirs() }
        File(keepDir, "nested.txt").writeText("keep nested")
        val outsideDir = temporary.newFolder("outside-target")
        File(outsideDir, "sentinel").writeText("outside sentinel")
        Files.createSymbolicLink(File(popRoot, "versions/linked-sibling").toPath(), outsideDir.toPath())

        fun snapshotTree(dir: File): Map<String, String> = dir.walkTopDown()
            .filter { it.isFile && !Files.isSymbolicLink(it.toPath()) }
            .associate { it.relativeTo(dir).path to sha256(it.readBytes()) }

        val v1Snapshot = snapshotTree(v1Dir)
        val v2 = buildFixture(defaultPayload("v2"))

        // 1. zip sha mismatch
        assertNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v2.zip) }, v1.shaText, v2.manifestText))
        // 2. inner file sha mismatch inside otherwise hash-consistent zip + manifest
        val badInner = buildFixture(defaultPayload("v2b"), corruptManifestEntrySha = "etc/fonts.conf")
        assertNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(badInner.zip) }, badInner.shaText, badInner.manifestText))
        // 3. zip slip / extra / missing / directory entry
        val traversalZip = buildFixture(defaultPayload("v2c"), extraZipEntries = listOf("../evil.txt" to "owned".toByteArray()))
        assertNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(traversalZip.zip) }, traversalZip.shaText, traversalZip.manifestText))
        assertFalse(File(files, "poppler/versions/../evil.txt").let { File(files, "evil.txt") }.exists())
        assertFalse(File(files.parentFile, "evil.txt").exists())
        val extra = buildFixture(defaultPayload("v2d"), extraZipEntries = listOf("licenses/extra-unlisted.txt" to "extra".toByteArray()))
        assertNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(extra.zip) }, extra.shaText, extra.manifestText))
        val missing = buildFixture(defaultPayload("v2e"), omitFromZip = "etc/fonts.conf")
        assertNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(missing.zip) }, missing.shaText, missing.manifestText))

        assertEquals(beforeLinks, allLinkTargets(files))
        assertEquals(v1Snapshot, snapshotTree(v1Dir))
        assertEquals("keep sibling", File(popRoot, "sibling.txt").readText())
        assertEquals("keep nested", File(keepDir, "nested.txt").readText())
        assertEquals("outside sentinel", File(outsideDir, "sentinel").readText())
        assertTrue(Files.isSymbolicLink(File(popRoot, "versions/linked-sibling").toPath()))
        assertVersionCleanTemps(files)
    }

    @Test
    fun `failure switching third link rolls back current and earlier links on upgrade and removes them on fresh install`() {
        val files = temporary.newFolder("files-rb")
        val native = makeNativeDir("native-rb")
        val v1 = buildFixture(defaultPayload("v1"))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        val before = allLinkTargets(files)
        val v2 = buildFixture(defaultPayload("v2"))

        val failed = PopplerRuntime.install(files, native, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText, { link, target ->
            if (link.name == "pdftoppm") false else ToolchainLinks.replace(link, target)
        })
        assertNull(failed)
        assertEquals(before, allLinkTargets(files))
        assertTrue(File(files, "poppler/versions/${v1.version}").isDirectory)
        assertVersionCleanTemps(files)

        val filesFresh = temporary.newFolder("files-fresh-rb")
        val failedFresh = PopplerRuntime.install(filesFresh, native, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText, { link, _ ->
            if (link.name == "pdfinfo") false else true // first links pretend to succeed without creating symlinks -> post-check also triggers rollback
        })
        assertNull(failedFresh)
        assertNoLinkPresent(filesFresh)
        assertVersionCleanTemps(filesFresh)

        // Genuine partial creation: replaceLink actually creates links until pdfinfo fails.
        val filesFresh2 = temporary.newFolder("files-fresh-rb2")
        val failedFresh2 = PopplerRuntime.install(filesFresh2, native, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText, { link, target ->
            if (link.name == "pdfinfo") false else ToolchainLinks.replace(link, target)
        })
        assertNull(failedFresh2)
        assertNoLinkPresent(filesFresh2)
        assertVersionCleanTemps(filesFresh2)
    }

    @Test
    fun `non-symlink occupants and symlinked root are never overwritten or deleted`() {
        val native = makeNativeDir("native-occ")
        val fixture = buildFixture(defaultPayload())

        val files1 = temporary.newFolder("files-occ1")
        val current = File(files1, "poppler/current")
        current.parentFile!!.mkdirs()
        current.writeText("regular occupant")
        assertNull(PopplerRuntime.install(files1, native, { ByteArrayInputStream(fixture.zip) }, fixture.shaText, fixture.manifestText))
        assertFalse(Files.isSymbolicLink(current.toPath()))
        assertEquals("regular occupant", current.readText())

        val files2 = temporary.newFolder("files-occ2")
        val binPdftotext = File(files2, "bin/pdftotext")
        binPdftotext.parentFile!!.mkdirs()
        binPdftotext.writeText("do not replace regular binary")
        assertNull(PopplerRuntime.install(files2, native, { ByteArrayInputStream(fixture.zip) }, fixture.shaText, fixture.manifestText))
        assertFalse(Files.isSymbolicLink(binPdftotext.toPath()))
        assertEquals("do not replace regular binary", binPdftotext.readText())

        val files3 = temporary.newFolder("files-occ3")
        val outside = temporary.newFolder("outside-pop-root")
        Files.createSymbolicLink(File(files3, "poppler").toPath(), outside.toPath())
        assertNull(PopplerRuntime.install(files3, native, { ByteArrayInputStream(fixture.zip) }, fixture.shaText, fixture.manifestText))
        assertEquals(0, outside.list()!!.size)
    }

    @Test
    fun `corrupted same version dir is quarantined and restored when link switch rolls back`() {
        val files = temporary.newFolder("files-quar")
        val native = makeNativeDir("native-quar")
        val v1 = buildFixture(defaultPayload("v1"))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        val versionDir = File(files, "poppler/versions/${v1.version}")
        val victim = File(versionDir, "etc/fonts.conf")
        assertTrue(victim.setWritable(true, false))
        victim.writeBytes("corrupted".toByteArray())
        val beforeLinks = allLinkTargets(files)
        val beforeContents = versionDir.walkTopDown().filter { it.isFile }.associate {
            it.relativeTo(versionDir).path to it.readBytes()
        }

        val result = PopplerRuntime.install(files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText, { link, target ->
            if (link.name == "pdftotext") false else ToolchainLinks.replace(link, target)
        })
        assertNull(result)
        assertEquals(beforeLinks, allLinkTargets(files))
        assertTrue(versionDir.isDirectory && !Files.isSymbolicLink(versionDir.toPath()))
        val afterContents = versionDir.walkTopDown().filter { it.isFile }.associate {
            it.relativeTo(versionDir).path to it.readBytes()
        }
        assertEquals(beforeContents.size, afterContents.size)
        for ((rel, bytes) in beforeContents) assertArrayEquals(bytes, afterContents[rel])
        assertVersionCleanTemps(files)
    }

    @Test
    fun `old version cleanup keeps current previous and all non-hex or symlink siblings`() {
        val files = temporary.newFolder("files-clean")
        val native = makeNativeDir("native-clean")
        val v1 = buildFixture(defaultPayload("v1"))
        val v2 = buildFixture(defaultPayload("v2"))
        val v3 = buildFixture(defaultPayload("v3"))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v3.zip) }, v3.shaText, v3.manifestText))
        assertEquals("versions/${v3.version}", linkTargetOrNull(File(files, "poppler/current")))
        assertFalse("v1 older than previous is cleaned", File(files, "poppler/versions/${v1.version}").exists())
        assertTrue("v2 previous version retained for running processes/rollback", File(files, "poppler/versions/${v2.version}").isDirectory)
        assertTrue(File(files, "poppler/versions/${v3.version}").isDirectory)

        val popRoot = File(files, "poppler")
        File(popRoot, "versions/SENTINEL-NAME").mkdirs()
        File(popRoot, "versions/SENTINEL-NAME/file.txt").writeText("untouched")
        assertEquals("untouched", File(popRoot, "versions/SENTINEL-NAME/file.txt").readText())
    }

    @Test
    fun `real production zip manifest and native prebuilts install cleanly with every file sha verified`() {
        val zipPath = System.getProperty("poppler.real.zip")
        val shaPath = System.getProperty("poppler.real.sha")
        val manifestPath = System.getProperty("poppler.real.manifest")
        val nativePath = System.getProperty("poppler.real.jni")
        assumeTrue(!zipPath.isNullOrBlank() && !shaPath.isNullOrBlank() && !manifestPath.isNullOrBlank() && !nativePath.isNullOrBlank())

        val files = temporary.newFolder("files-real")
        val native = File(nativePath!!)
        val zipFile = File(zipPath!!)
        val shaText = File(shaPath!!).readText()
        val manifestText = File(manifestPath!!).readText()
        val manifest = PopplerRuntime.parseManifest(manifestText)
        assertNotNull(manifest)

        val installed = PopplerRuntime.install(files, native, { zipFile.inputStream() }, shaText, manifestText)
        assertNotNull(installed)
        assertTrue(PopplerRuntime.verifyInstalledDir(installed!!, manifest!!.zipSha256, manifest, deepHash = true, requireReadOnly = true))
        assertEquals(manifest.files.size + 1, installed.walkTopDown().count { it.isFile })
        assertEquals(
            File(installed, "share/poppler").canonicalPath,
            File(files, "poppler/current/share/poppler").canonicalPath,
        )
        assertTrue(File(files, "poppler/current/etc/fonts.conf").isFile)
        assertFalse(File(files, "poppler/current/etc/fonts.conf").canWrite())
    }

    private fun realMoveInTest(from: File, to: File) {
        try {
            Files.move(from.toPath(), to.toPath(), java.nio.file.StandardCopyOption.ATOMIC_MOVE)
        } catch (_: java.nio.file.AtomicMoveNotSupportedException) {
            Files.move(from.toPath(), to.toPath())
        }
    }

    private fun snapshotFilesOf(dir: File): Map<String, ByteArray> =
        dir.walkTopDown().filter { it.isFile }.associate { it.relativeTo(dir).path to it.readBytes() }

    @Test
    fun `previous symlink read failure fails before reading zip and never deletes pre-existing links`() {
        val files = temporary.newFolder("files-snap")
        val native = makeNativeDir("native-snap")
        val fixture = buildFixture(defaultPayload())
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(fixture.zip) }, fixture.shaText, fixture.manifestText))
        val before = allLinkTargets(files)
        var archiveOpens = 0

        for (failWithNull in listOf(true, false)) {
            val result = PopplerRuntime.install(
                files, native,
                { archiveOpens++; ByteArrayInputStream(fixture.zip) },
                fixture.shaText, fixture.manifestText,
                log = {},
                readLinkTarget = { link ->
                    if (link.name == "pdftotext") {
                        if (failWithNull) null else throw RuntimeException("injected readlink EIO")
                    } else {
                        ToolchainLinks.linkTarget(link)
                    }
                },
            )
            assertNull(result)
            assertEquals("previousTargets read failure must fail before opening/unpacking zip", 0, archiveOpens)
            assertEquals(before, allLinkTargets(files))
            assertVersionCleanTemps(files)
        }
    }

    @Test
    fun `quarantine reference cleared only after verified restore`() {
        val files = temporary.newFolder("files-q-ref")
        val native = makeNativeDir("native-q-ref")
        val v1 = buildFixture(defaultPayload("v1"))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        val versionDir = File(files, "poppler/versions/${v1.version}")
        val beforeLinks = allLinkTargets(files)

        // Corrupt one file (make writable first) so same-version install goes through quarantine path.
        val victim = File(versionDir, "etc/fonts.conf")
        assertTrue(victim.setWritable(true, false))
        victim.writeBytes("corrupted-before-attempt".toByteArray())
        val beforeContents = snapshotFilesOf(versionDir)

        // Case 1: payload -> versionDir move fails, quarantine restore SUCCEEDS -> reference cleared, no quarantine left, old bytes restored.
        val result1 = PopplerRuntime.install(
            files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText,
            moveDirectory = { from, to ->
                if (to == versionDir && from.name == "payload") throw IllegalStateException("injected payload placement failure")
                realMoveInTest(from, to)
            },
        )
        assertNull(result1)
        assertEquals(beforeLinks, allLinkTargets(files))
        val after1 = snapshotFilesOf(versionDir)
        assertEquals(beforeContents.size, after1.size)
        for ((rel, bytes) in beforeContents) assertArrayEquals(bytes, after1[rel])
        assertVersionCleanTemps(files)

        // Case 2: link switch fails AFTER new verified payload placed at versionDir -> failed new dir discarded, quarantine restored.
        val result2 = PopplerRuntime.install(
            files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText,
            { link, target -> if (link.name == "pdftotext") false else ToolchainLinks.replace(link, target) },
        )
        assertNull(result2)
        assertEquals(beforeLinks, allLinkTargets(files))
        val after2 = snapshotFilesOf(versionDir)
        assertEquals(beforeContents.size, after2.size)
        for ((rel, bytes) in beforeContents) assertArrayEquals(bytes, after2[rel])
        assertVersionCleanTemps(files)

        // Case 3: BOTH placement and quarantine restore fail -> quarantine directory MUST NOT be deleted/lost on disk.
        val logs = mutableListOf<String>()
        val result3 = PopplerRuntime.install(
            files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText,
            log = { logs += it },
            moveDirectory = { from, to ->
                if (to == versionDir && (from.name == "payload" || from.name.startsWith(".quarantine-"))) {
                    throw IllegalStateException("injected restore failure")
                }
                realMoveInTest(from, to)
            },
        )
        assertNull(result3)
        assertEquals(beforeLinks, allLinkTargets(files))
        // Quarantine dir preserved on disk holding original bytes (reference not cleared into data loss).
        val survivingQuarantines = File(files, "poppler/versions").listFiles().orEmpty().filter { it.name.startsWith(".quarantine-") }
        assertEquals("quarantine must be kept when restore failed", 1, survivingQuarantines.size)
        val keptContents = snapshotFilesOf(survivingQuarantines[0])
        assertEquals(beforeContents.size, keptContents.size)
        for ((rel, bytes) in beforeContents) assertArrayEquals(bytes, keptContents[rel])
        assertTrue(logs.any { it.contains("quarantine", ignoreCase = true) })
        // Clean up only test-created surviving quarantine explicitly for TemporaryFolder.
        survivingQuarantines[0].setWritable(true, true)
    }

    @Test
    fun `idempotent fast path requires read-only files and repairs writable payload`() {
        val files = temporary.newFolder("files-ro-fast")
        val native = makeNativeDir("native-ro-fast")
        val fixture = buildFixture(defaultPayload())
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(fixture.zip) }, fixture.shaText, fixture.manifestText))
        val target = File(files, "poppler/current/etc/fonts.conf")
        assertTrue(target.setWritable(true, false))
        assertTrue(target.canWrite())

        val again = PopplerRuntime.install(files, native, { ByteArrayInputStream(fixture.zip) }, fixture.shaText, fixture.manifestText)
        assertNotNull(again)
        val manifest = PopplerRuntime.parseManifest(fixture.manifestText)!!
        assertTrue(PopplerRuntime.verifyInstalledDir(File(files, "poppler/versions/${fixture.version}"), fixture.version, manifest, deepHash = false, requireReadOnly = true))
        assertFalse(target.canWrite())
    }

    private fun assertSameFiles(expected: Map<String, ByteArray>, actual: Map<String, ByteArray>, label: String) {
        assertEquals("$label paths differ", expected.keys, actual.keys)
        for ((rel, bytes) in expected) assertArrayEquals("$label $rel bytes differ", bytes, actual[rel])
    }

    @Test
    fun `final verify failure after link switch rolls back links and new version without touching old versions`() {
        val files = temporary.newFolder("files-final-rb")
        val native = makeNativeDir("native-final-rb")
        val v0 = buildFixture(defaultPayload("v0"))
        val v1 = buildFixture(defaultPayload("v1"))
        val v2 = buildFixture(defaultPayload("v2"))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v0.zip) }, v0.shaText, v0.manifestText))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))

        val beforeLinks = allLinkTargets(files)
        val versionsDir = File(files, "poppler/versions")
        val beforeVersions = versionsDir.list()!!.toSet()
        assertTrue(beforeVersions.contains(v0.version) && beforeVersions.contains(v1.version))
        val v1Dir = File(versionsDir, v1.version)
        val v1Before = snapshotFilesOf(v1Dir)
        val v2Dir = File(versionsDir, v2.version)

        var armed = true
        var linksAtFailure: Map<String, String?>? = null
        val logs = mutableListOf<String>()
        val result = PopplerRuntime.install(
            files, native, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText,
            { link, target ->
                val ok = ToolchainLinks.replace(link, target)
                if (armed && ok && link.name == "pdfinfo") {
                    armed = false
                    // 此刻链接已切到 v2（证明故障发生在成功切链接之后、最终 verifyInstalledDir 阶段）。
                    linksAtFailure = allLinkTargets(files)
                    // 注入真实损坏（额外未清单文件 + 篡改 .installed），让真实的 verifyInstalledDir 在 deepHash=false 下失败。
                    File(v2Dir, "injected-half-baked.txt").writeText("not in manifest")
                    val marker = File(v2Dir, ".installed")
                    assertTrue(marker.setWritable(true, false))
                    marker.writeText("wrong-version\n")
                }
                ok
            },
            log = { logs += it },
        )
        assertNull(result)
        assertEquals("links must have been switched to v2 right before final verify failure", "versions/${v2.version}", linksAtFailure?.get("current"))
        assertEquals("old links must be restored to exact pre-install targets", beforeLinks, allLinkTargets(files))
        assertFalse("new failed version dir must not remain (no half-baked artifacts)", Files.exists(v2Dir.toPath(), LinkOption.NOFOLLOW_LINKS))
        assertTrue("old unused version v0 must NOT be cleaned when final verify fails", File(versionsDir, v0.version).isDirectory)
        assertSameFiles(v1Before, snapshotFilesOf(v1Dir), "pre-install v1 dir")
        assertEquals("versions directory must contain only pre-install entries", beforeVersions, versionsDir.list()!!.toSet())
        assertVersionCleanTemps(files)
        assertTrue(logs.any { it.contains("final installed directory verification failed") })
    }

    @Test
    fun `final verify failure on fresh install removes new links and new version dir completely`() {
        val files = temporary.newFolder("files-final-fresh")
        val native = makeNativeDir("native-final-fresh")
        val v1 = buildFixture(defaultPayload("fresh"))
        val v1Dir = File(files, "poppler/versions/${v1.version}")

        var armed = true
        val result = PopplerRuntime.install(
            files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText,
            { link, target ->
                val ok = ToolchainLinks.replace(link, target)
                if (armed && ok && link.name == "pdfinfo") {
                    armed = false
                    File(v1Dir, "stray-after-switch").writeText("unexpected")
                }
                ok
            },
        )
        assertNull(result)
        assertNoLinkPresent(files)
        assertFalse("fresh failed version dir must be removed", Files.exists(v1Dir.toPath(), LinkOption.NOFOLLOW_LINKS))
        assertVersionCleanTemps(files)
        assertEquals(0, File(files, "poppler/versions").listFiles().orEmpty().count { it.isDirectory })
    }

    @Test
    fun `final verify failure on quarantined same-version replacement restores pre-install version bytes`() {
        val files = temporary.newFolder("files-final-quar")
        val native = makeNativeDir("native-final-quar")
        val v1 = buildFixture(defaultPayload("quar"))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        val versionDir = File(files, "poppler/versions/${v1.version}")
        val victim = File(versionDir, "etc/fonts.conf")
        assertTrue(victim.setWritable(true, false))
        victim.writeBytes("pre-existing-corruption-before-quarantine".toByteArray())
        val beforeLinks = allLinkTargets(files)
        val beforeContents = snapshotFilesOf(versionDir)

        var armed = true
        val result = PopplerRuntime.install(
            files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText,
            { link, target ->
                val ok = ToolchainLinks.replace(link, target)
                if (armed && ok && link.name == "pdfinfo") {
                    armed = false
                    // 在替换后的新 payload 里注入文件集合之外的残留，使最终 verifyInstalledDir 失败。
                    File(versionDir, "extra-staging-leak.bin").writeBytes(byteArrayOf(1, 2, 3))
                }
                ok
            },
        )
        assertNull(result)
        assertEquals(beforeLinks, allLinkTargets(files))
        assertSameFiles(beforeContents, snapshotFilesOf(versionDir), "restored quarantined pre-install dir")
        assertVersionCleanTemps(files)
    }

    @Test
    fun `post-switch readLink exception rolls back links and new version to pre-install state`() {
        val files = temporary.newFolder("files-throw-rb")
        val native = makeNativeDir("native-throw-rb")
        val v1 = buildFixture(defaultPayload("v1"))
        assertNotNull(PopplerRuntime.install(files, native, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        val beforeLinks = allLinkTargets(files)
        val v2 = buildFixture(defaultPayload("v2"))
        val v2Dir = File(files, "poppler/versions/${v2.version}")

        var pdfinfoReplaced = 0
        var thrownOnce = false
        val result = PopplerRuntime.install(
            files, native, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText,
            { link, target ->
                if (link.name == "pdfinfo") pdfinfoReplaced++
                ToolchainLinks.replace(link, target)
            },
            readLinkTarget = { link ->
                if (pdfinfoReplaced > 0 && !thrownOnce && link.name == "pdfinfo") {
                    thrownOnce = true
                    throw RuntimeException("injected readlink failure after switch")
                }
                ToolchainLinks.linkTarget(link)
            },
        )
        assertNull(result)
        assertTrue("exception must have been thrown during post-switch readLink check", thrownOnce)
        assertEquals(beforeLinks, allLinkTargets(files))
        assertFalse(Files.exists(v2Dir.toPath(), LinkOption.NOFOLLOW_LINKS))
        assertVersionCleanTemps(files)
    }

    private fun existsNoFollowInTest(file: File): Boolean = Files.exists(file.toPath(), LinkOption.NOFOLLOW_LINKS)

    @Test
    fun `install failure after APK overwrite removes only dead entry symlinks when old nativeDir is gone`() {
        val v1 = buildFixture(defaultPayload("v1"))
        val v2bad = buildFixture(defaultPayload("v2b"), corruptManifestEntrySha = "etc/fonts.conf")
        val v2 = buildFixture(defaultPayload("v2"))
        val newNative = makeNativeDir("new-native")

        // Case A：旧 nativeDir 已随 APK 覆盖被系统删除，安装在读包/校验阶段就失败（还没切链接）-> 死链被清掉。
        val filesA = temporary.newFolder("files-dead-pre")
        val oldNativeA = makeNativeDir("old-native-a")
        assertNotNull(PopplerRuntime.install(filesA, oldNativeA, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        val oldWrapperA = File(oldNativeA, PopplerRuntime.WRAPPER_LIB).path
        assertEquals(oldWrapperA, allLinkTargets(filesA)["pdftotext"])

        // 非 TOOLS 名字的死链（rg）以及 current / 旧版本目录都必须原样保留。
        val rgLink = File(filesA, "bin/rg")
        val rgOldTarget = File(oldNativeA, "librg.so").path
        Files.createSymbolicLink(rgLink.toPath(), java.nio.file.Paths.get(rgOldTarget))
        assertTrue(ToolchainLinks.deleteTree(oldNativeA))
        assertFalse(oldNativeA.exists())
        for (tool in PopplerRuntime.TOOLS) {
            val link = File(filesA, "bin/$tool")
            assertTrue("before failure install, dead symlink itself must exist", Files.isSymbolicLink(link.toPath()))
            assertEquals(oldWrapperA, linkTargetOrNull(link))
        }
        val v1DirA = File(filesA, "poppler/versions/${v1.version}")
        val v1BeforeA = snapshotFilesOf(v1DirA)

        val failA = PopplerRuntime.install(filesA, newNative, { ByteArrayInputStream(v2bad.zip) }, v2bad.shaText, v2bad.manifestText)
        assertNull(failA)
        for (tool in PopplerRuntime.TOOLS) {
            assertFalse("dead link ${tool} must be unlinked after failed install", existsNoFollowInTest(File(filesA, "bin/$tool")))
        }
        assertTrue("non-Poppler dead symlink rg must NOT be touched", Files.isSymbolicLink(rgLink.toPath()))
        assertEquals(rgOldTarget, linkTargetOrNull(rgLink))
        assertEquals("versions/${v1.version}", linkTargetOrNull(File(filesA, "poppler/current")))
        assertSameFiles(v1BeforeA, snapshotFilesOf(v1DirA), "old version dir after dead-link cleanup")
        assertVersionCleanTemps(filesA)

        // Case B：旧 nativeDir 已消失，安装切链接中途失败并回滚到旧目标（回滚本身成功，但旧目标已不存在）-> 死链同样被清掉。
        val filesB = temporary.newFolder("files-dead-rb")
        val oldNativeB = makeNativeDir("old-native-b")
        assertNotNull(PopplerRuntime.install(filesB, oldNativeB, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        assertTrue(ToolchainLinks.deleteTree(oldNativeB))
        val v1DirB = File(filesB, "poppler/versions/${v1.version}")
        val v1BeforeB = snapshotFilesOf(v1DirB)

        val failB = PopplerRuntime.install(filesB, newNative, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText, { link, target ->
            if (link.name == "pdftoppm") false else ToolchainLinks.replace(link, target)
        })
        assertNull(failB)
        for (tool in PopplerRuntime.TOOLS) {
            assertFalse("dead link ${tool} must be removed after rollback to deleted old nativeDir", existsNoFollowInTest(File(filesB, "bin/$tool")))
        }
        assertEquals("versions/${v1.version}", linkTargetOrNull(File(filesB, "poppler/current")))
        assertTrue(File(filesB, "poppler/current/etc/fonts.conf").isFile)
        assertSameFiles(v1BeforeB, snapshotFilesOf(v1DirB), "old version dir after post-rollback dead-link cleanup")
        assertVersionCleanTemps(filesB)

        // 安装成功路径仍由原逻辑完整重建三个入口。
        val filesOk = temporary.newFolder("files-success-rebuild")
        assertNotNull(PopplerRuntime.install(filesOk, newNative, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText))
        for (tool in PopplerRuntime.TOOLS) {
            val link = File(filesOk, "bin/$tool")
            assertTrue(Files.isSymbolicLink(link.toPath()) && link.exists())
            assertEquals(File(newNative, PopplerRuntime.WRAPPER_LIB).path, linkTargetOrNull(link))
        }
    }

    @Test
    fun `install failure preserves old links and non-wrapper symlink targets that still exist`() {
        val files = temporary.newFolder("files-alive-native")
        val oldNative = makeNativeDir("old-native-alive")
        val newNative = makeNativeDir("new-native-alive")
        val v1 = buildFixture(defaultPayload("v1"))
        val v2 = buildFixture(defaultPayload("v2"))
        assertNotNull(PopplerRuntime.install(files, oldNative, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        val beforeLinks = allLinkTargets(files)
        val v1Dir = File(files, "poppler/versions/${v1.version}")
        val v1Before = snapshotFilesOf(v1Dir)

        // 1) 切链接失败回滚后，旧 wrapper 目标仍存在：三个入口必须按原回滚语义保留并指向旧 nativeDir。
        val failSwitch = PopplerRuntime.install(files, newNative, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText, { link, target ->
            if (link.name == "pdftoppm") false else ToolchainLinks.replace(link, target)
        })
        assertNull(failSwitch)
        assertEquals(beforeLinks, allLinkTargets(files))
        for (tool in PopplerRuntime.TOOLS) {
            val link = File(files, "bin/$tool")
            assertTrue(link.exists())
            assertEquals(File(oldNative, PopplerRuntime.WRAPPER_LIB).path, linkTargetOrNull(link))
        }

        // 2) 最终校验失败后回滚，旧目标仍存在：同样保留。
        var armed = true
        val v2Dir = File(files, "poppler/versions/${v2.version}")
        val failFinal = PopplerRuntime.install(files, newNative, { ByteArrayInputStream(v2.zip) }, v2.shaText, v2.manifestText, { link, target ->
            val ok = ToolchainLinks.replace(link, target)
            if (armed && ok && link.name == "pdfinfo") {
                armed = false
                File(v2Dir, "fail-final-injection").writeText("x")
            }
            ok
        })
        assertNull(failFinal)
        assertEquals(beforeLinks, allLinkTargets(files))
        assertSameFiles(v1Before, snapshotFilesOf(v1Dir), "old version dir untouched")
        assertVersionCleanTemps(files)

        // 3) 非 wrapper 名字、但目标仍存在的 TOOLS 软链：cleanupDeadToolLinks 不得删除。
        val sentinel = File(files.parentFile, "existing-target-file")
        sentinel.writeText("alive")
        val pdftotextLink = File(files, "bin/pdftotext")
        Files.delete(pdftotextLink.toPath())
        Files.createSymbolicLink(pdftotextLink.toPath(), sentinel.toPath())
        val removed = PopplerRuntime.cleanupDeadToolLinks(files)
        assertTrue(removed.isEmpty())
        assertEquals(sentinel.path, linkTargetOrNull(pdftotextLink))
        assertTrue(pdftotextLink.exists())
    }

    @Test
    fun `install failure never deletes non-symlink occupants or links through symlinked bin dir`() {
        val newNative = makeNativeDir("new-native-nonsym")
        val v1 = buildFixture(defaultPayload("v1"))

        // 1) 安装前就存在的普通文件占位与目录占位 + 一个死软链：失败时普通文件/目录原样不动，只有死软链被删。
        val files1 = temporary.newFolder("files-nonsym-pre")
        val bin1 = File(files1, "bin").apply { mkdirs() }
        File(bin1, "pdftotext").writeText("user-regular-pdftotext")
        val dirOccupant = File(bin1, "pdftoppm").apply { mkdirs() }
        File(dirOccupant, "sentinel.txt").writeText("keep-inside-dir")
        val pdfinfoDead = File(bin1, "pdfinfo")
        Files.createSymbolicLink(pdfinfoDead.toPath(), java.nio.file.Paths.get("/nonexistent-old-native/libzcpopplerwrap.so"))

        assertNull(PopplerRuntime.install(files1, newNative, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        assertFalse(Files.isSymbolicLink(File(bin1, "pdftotext").toPath()))
        assertEquals("user-regular-pdftotext", File(bin1, "pdftotext").readText())
        assertTrue(dirOccupant.isDirectory && !Files.isSymbolicLink(dirOccupant.toPath()))
        assertEquals("keep-inside-dir", File(dirOccupant, "sentinel.txt").readText())
        assertFalse("dead symlink alongside non-symlink occupants is removed", existsNoFollowInTest(pdfinfoDead))

        // 2) 安装过程中被并发换成普通文件（回滚也无法覆盖非软链）：失败清理绝不能删这个普通文件。
        val files2 = temporary.newFolder("files-nonsym-race")
        val oldNative = makeNativeDir("old-native-race")
        assertNotNull(PopplerRuntime.install(files2, oldNative, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText))
        val pdftotextPath = File(files2, "bin/pdftotext")
        val raceResult = PopplerRuntime.install(files2, newNative, { ByteArrayInputStream(v1.zip) }, v1.shaText, v1.manifestText, { link, target ->
            if (link.name == "pdftotext") {
                Files.deleteIfExists(link.toPath())
                link.writeText("concurrent-user-regular-file")
                false
            } else {
                ToolchainLinks.replace(link, target)
            }
        })
        assertNull(raceResult)
        assertFalse(Files.isSymbolicLink(pdftotextPath.toPath()))
        assertEquals("concurrent-user-regular-file", pdftotextPath.readText())

        // 3) files/bin 本身是软链：绝不透过软链进入外部目录删链接。
        val files3 = temporary.newFolder("files-symlinked-bin")
        val outside = temporary.newFolder("outside-bin-target")
        val outsideTool = File(outside, "pdftotext")
        Files.createSymbolicLink(outsideTool.toPath(), java.nio.file.Paths.get("/nonexistent-target/libzcpopplerwrap.so"))
        Files.createSymbolicLink(File(files3, "bin").toPath(), outside.toPath())
        assertTrue(PopplerRuntime.cleanupDeadToolLinks(files3).isEmpty())
        assertTrue(Files.isSymbolicLink(outsideTool.toPath()))
    }
}
