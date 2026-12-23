package com.tangzhuo.zcode.engine

import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Path
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.PosixFilePermission
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.ZipFile

/**
 * Poppler runtime installer core (pure JVM: no android.* imports, no org.json, no Log).
 *
 * Layout (all under protected files/poppler, read-only to model code):
 *   files/poppler/versions/<full zip sha256>/   versioned payload + .installed marker
 *   files/poppler/current -> versions/<sha>     atomic relative symlink via ToolchainLinks.replace
 *   files/bin/{pdftotext,pdftoppm,pdfinfo} -> <nativeDir>/libzcpopplerwrap.so
 *
 * Guarantees enforced here:
 * - Never calls EngineInstaller.installAssetZip (so never triggers its deleteOld sibling deletion).
 * - Verifies .sha256 (strict 64 lowercase hex), zip byte count and zip SHA-256, manifest schema,
 *   exact zip entry set, safe relative paths (no .., leading /, backslash, duplicate or dir entries),
 *   and EVERY extracted file's byte count and SHA-256 in a private staging directory before publication.
 * - Moves verified payload into versions/<sha> with an atomic directory rename; makes every payload
 *   file (including .installed) read-only; never follows or deletes symlinks in version roots.
 * - Switches current and all three files/bin links with ToolchainLinks.replace (atomic temp symlink +
 *   rename, refuses non-symlink occupants); quarantine and old-version cleanup run ONLY after the
 *   post-switch final verifyInstalledDir passes. Any failure (including final verification) rolls
 *   back links to their exact prior state and restores quarantined prior version bytes or removes a
 *   newly placed version directory that did not exist before install. After failed install, dead entry
 *   symlinks (only the three TOOLS in files/bin, and only when their target no longer exists) are removed
 *   so APK-overwrite stale links into a deleted nativeLibraryDir never remain as dead entry points.
 * - Never deletes sibling files, non-hex directory names, symlinks or occupied regular files.
 *   Old version cleanup only removes plain 64-hex directories other than current and previous.
 */
object PopplerRuntime {
    const val WRAPPER_LIB = "libzcpopplerwrap.so"
    val TOOLS = listOf("pdftotext", "pdftoppm", "pdfinfo")
    val NATIVE_TOOL_LIBS = mapOf(
        "pdftotext" to "libzcpdftotext.so",
        "pdftoppm" to "libzcpdftoppm.so",
        "pdfinfo" to "libzcpdfinfo.so",
    )

    private const val MAX_MANIFEST_FILES = 2_000
    private const val MAX_TOTAL_BYTES = 64L * 1024L * 1024L
    private const val MAX_ZIP_BYTES = 128L * 1024L * 1024L
    private const val MAX_SINGLE_FILE_BYTES = 64L * 1024L * 1024L
    private val DATA_SUBDIRS = listOf("cMap", "cidToUnicode", "nameToUnicode", "unicodeMap")
    private val REQUIRED_FILES = setOf(
        "etc/fonts.conf",
        "licenses/poppler/COPYING",
        "licenses/poppler/COPYING3",
        "licenses/poppler-data/COPYING",
        "licenses/poppler-data/COPYING.adobe",
        "licenses/poppler-data/COPYING.gpl2",
        "licenses/freetype/LICENSE.TXT",
        "licenses/freetype/FTL.TXT",
        "licenses/freetype/GPLv2.TXT",
        "licenses/libjpeg-turbo/LICENSE.md",
        "licenses/libjpeg-turbo/README.ijg",
        "licenses/openjpeg/LICENSE",
        "licenses/libpng/LICENSE",
        "licenses/lcms2/LICENSE",
        "licenses/expat/COPYING",
        "licenses/fontconfig/COPYING",
        "licenses/SOURCES.txt",
        "licenses/NOTICE.txt",
    )
    private val MANIFEST_TOP_KEYS = setOf(
        "schema", "name", "popplerVersion", "popplerDataVersion", "fontconfigVersion",
        "zipBytes", "zipSha256", "sourcesLockSha256", "files",
    )

    data class FileSpec(val path: String, val bytes: Long, val sha256: String)
    data class Manifest(
        val popplerVersion: String,
        val popplerDataVersion: String,
        val fontconfigVersion: String,
        val zipBytes: Long,
        val zipSha256: String,
        val sourcesLockSha256: String,
        val files: Map<String, FileSpec>,
    )

    fun root(filesDir: File): File = File(filesDir, "poppler")
    fun versionsRoot(filesDir: File): File = File(root(filesDir), "versions")
    fun currentLink(filesDir: File): File = File(root(filesDir), "current")
    fun stableLinkTarget(version: String): String = "versions/$version"

    /** App-managed fontconfig metadata cache root (child XDG_CACHE_HOME; cache lands in fontconfig/). */
    fun fontconfigCacheDir(filesDir: File): File = File(filesDir.parentFile, "cache/poppler-fontconfig")

    /** <current>/share/poppler for callers that only need a stable path (wrapper resolves real version dir itself). */
    fun stableDataDir(filesDir: File): File = File(currentLink(filesDir), "share/poppler")
    fun stableFontsConf(filesDir: File): File = File(currentLink(filesDir), "etc/fonts.conf")

    fun isHex64(value: String): Boolean = value.length == 64 && value.all { it in '0'..'9' || it in 'a'..'f' }

    fun parseSha256Text(text: String): String? {
        val trimmed = text.trim()
        return if (isHex64(trimmed)) trimmed else null
    }

    private fun safeRelativePath(path: String): Boolean {
        if (path.isEmpty() || '\\' in path || '\u0000' in path || path.startsWith("/")) return false
        if (path.any { it.code < 0x20 }) return false
        val parts = path.split("/")
        if (parts.any { it.isEmpty() || it == "." || it == ".." }) return false
        return parts.joinToString("/") == path
    }

    private fun allowedPayloadPath(path: String): Boolean {
        if (!safeRelativePath(path)) return false
        if (path == "etc/fonts.conf") return true
        if (path.startsWith("licenses/") && path.length > "licenses/".length) return true
        return DATA_SUBDIRS.any { sub ->
            val prefix = "share/poppler/$sub/"
            path.startsWith(prefix) && path.length > prefix.length
        }
    }

    fun parseManifest(text: String): Manifest? = runCatching {
        val rootObj = StrictJsonParser(text).parseObject()
        require(rootObj.keys == MANIFEST_TOP_KEYS) { "unexpected manifest keys" }
        require((rootObj["schema"] as? Long) == 1L)
        require(rootObj["name"] == "poppler-runtime")
        val popVer = rootObj["popplerVersion"] as? String
        val dataVer = rootObj["popplerDataVersion"] as? String
        val fcVer = rootObj["fontconfigVersion"] as? String
        require(!popVer.isNullOrBlank() && !dataVer.isNullOrBlank() && !fcVer.isNullOrBlank())
        val zipBytes = rootObj["zipBytes"] as? Long ?: throw IllegalArgumentException("zipBytes")
        val zipSha = rootObj["zipSha256"] as? String ?: throw IllegalArgumentException("zipSha256")
        val lockSha = rootObj["sourcesLockSha256"] as? String ?: throw IllegalArgumentException("sourcesLockSha256")
        require(zipBytes in 1..MAX_ZIP_BYTES && isHex64(zipSha) && isHex64(lockSha))

        val rawFiles = rootObj["files"] as? Map<*, *> ?: throw IllegalArgumentException("files map")
        require(rawFiles.isNotEmpty() && rawFiles.size <= MAX_MANIFEST_FILES)
        val files = LinkedHashMap<String, FileSpec>()
        var total = 0L
        for ((k, v) in rawFiles) {
            val path = k as? String ?: throw IllegalArgumentException("path key")
            require(allowedPayloadPath(path))
            val obj = v as? Map<*, *> ?: throw IllegalArgumentException("file entry $path")
            require(obj.keys == setOf("bytes", "mode", "sha256") && obj["mode"] == "0644")
            val bytes = obj["bytes"] as? Long ?: throw IllegalArgumentException("bytes")
            val sha = obj["sha256"] as? String ?: throw IllegalArgumentException("sha256")
            require(bytes in 0..MAX_SINGLE_FILE_BYTES && isHex64(sha))
            total += bytes
            require(total <= MAX_TOTAL_BYTES)
            files[path] = FileSpec(path, bytes, sha)
        }
        require(REQUIRED_FILES.all { files.containsKey(it) }) { "missing required license/fontconfig entry" }
        for (sub in DATA_SUBDIRS) {
            require(files.keys.any { it.startsWith("share/poppler/$sub/") }) { "missing data subdir $sub" }
        }
        Manifest(popVer!!, dataVer!!, fcVer!!, zipBytes, zipSha, lockSha, files)
    }.getOrNull()

    private fun isSymlink(file: File): Boolean = ToolchainLinks.isSymlink(file)
    private fun existsNoFollow(file: File): Boolean =
        Files.exists(file.toPath(), LinkOption.NOFOLLOW_LINKS)

    private fun isPlainDir(file: File): Boolean = !isSymlink(file) && file.isDirectory

    private fun ensurePlainDir(dir: File): Boolean {
        if (existsNoFollow(dir)) return isPlainDir(dir)
        if (!dir.mkdirs() && !dir.isDirectory) return false
        return isPlainDir(dir)
    }

    private fun sha256Hex(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { input ->
            val buf = ByteArray(32 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                if (n > 0) digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    private fun setPosix(file: File, perms: Set<PosixFilePermission>) {
        runCatching { Files.setPosixFilePermissions(file.toPath(), perms) }
    }

    private fun expectedDirsFor(files: Map<String, FileSpec>): Set<String> {
        val dirs = LinkedHashSet<String>()
        for (path in files.keys) {
            val parts = path.split("/")
            for (i in 1 until parts.size) dirs.add(parts.subList(0, i).joinToString("/"))
        }
        return dirs
    }

    /** Strict verification of a version directory against manifest (and .installed marker). */
    fun verifyInstalledDir(
        dir: File,
        expectedVersion: String,
        manifest: Manifest,
        deepHash: Boolean,
        requireReadOnly: Boolean = false,
    ): Boolean = runCatching {
        if (!isPlainDir(dir)) return false
        val marker = File(dir, ".installed")
        if (isSymlink(marker) || !marker.isFile || marker.readText(Charsets.UTF_8) != "$expectedVersion\n") return false

        val actualFiles = HashSet<String>()
        val actualDirs = HashSet<String>()
        fun walk(current: File, rel: String): Boolean {
            if (isSymlink(current)) return false
            val children = current.listFiles() ?: return false
            for (child in children) {
                if (isSymlink(child)) return false
                val childRel = if (rel.isEmpty()) child.name else "$rel/${child.name}"
                if (child.isDirectory) {
                    actualDirs.add(childRel)
                    if (!walk(child, childRel)) return false
                } else if (child.isFile) {
                    actualFiles.add(childRel)
                    if (childRel != ".installed") {
                        val spec = manifest.files[childRel] ?: return false
                        if (child.length() != spec.bytes) return false
                        if (requireReadOnly && child.canWrite()) return false
                        if (deepHash && sha256Hex(child) != spec.sha256) return false
                    }
                } else {
                    return false
                }
            }
            return true
        }
        if (!walk(dir, "")) return false
        actualFiles == (manifest.files.keys + ".installed").toSet() &&
            actualDirs == expectedDirsFor(manifest.files)
    }.getOrDefault(false)

    private fun moveDirAtomic(from: File, to: File) {
        require(!existsNoFollow(to)) { "destination already exists: $to" }
        try {
            Files.move(from.toPath(), to.toPath(), StandardCopyOption.ATOMIC_MOVE)
        } catch (_: AtomicMoveNotSupportedException) {
            Files.move(from.toPath(), to.toPath())
        }
    }

    /**
     * Core install/upgrade entry. Failures return null and roll back switched links/version directories; after rollback,
     * any remaining dead entry symlinks under files/bin (TOOLS only) whose targets no longer exist are removed.
     * [replaceLink] is injectable for rollback tests; default is ToolchainLinks.replace (atomic).
     */
    fun install(
        filesDir: File,
        nativeDir: File,
        zipAsset: () -> InputStream,
        sha256Text: String,
        manifestText: String,
        replaceLink: (File, String) -> Boolean = { link, target -> ToolchainLinks.replace(link, target) },
        log: (String) -> Unit = {},
        moveDirectory: (File, File) -> Unit = { from, to -> moveDirAtomic(from, to) },
        readLinkTarget: (File) -> String? = { ToolchainLinks.linkTarget(it) },
    ): File? {
        val result = try {
            installInner(filesDir, nativeDir, zipAsset, sha256Text, manifestText, replaceLink, log, moveDirectory, readLinkTarget)
        } catch (error: Throwable) {
            log("Poppler runtime install failed: ${error.javaClass.simpleName}: ${error.message}")
            null
        }
        if (result == null) {
            runCatching { cleanupDeadToolLinks(filesDir, log) }
        }
        return result
    }

    /**
     * After a failed install/upgrade (typically APK overwrite that removed the old nativeLibraryDir), delete ONLY
     * dead App-managed entry symlinks files/bin/{pdftotext,pdftoppm,pdfinfo} whose target no longer exists.
     * - Never deletes non-symlink regular files or directories (user/legacy occupants stay byte-for-byte intact).
     * - Never follows symlinks or deletes symlink targets (only unlinks the symlink itself via Files.deleteIfExists).
     * - Keeps symlinks whose target still exists (original rollback semantics).
     * - Never touches other files/bin entries (e.g. rg) or files/poppler/current, nor symlinked/non-directory files/bin roots.
     * Returns the names of removed links (idempotent).
     */
    fun cleanupDeadToolLinks(filesDir: File, log: (String) -> Unit = {}): List<String> {
        val removed = ArrayList<String>()
        runCatching {
            if (!isPlainDir(filesDir)) return emptyList()
            val binDir = File(filesDir, "bin")
            if (!isPlainDir(binDir)) return emptyList()
            for (tool in TOOLS) {
                val link = File(binDir, tool)
                if (!isSymlink(link)) continue
                if (!link.exists()) {
                    val deleted = runCatching { Files.deleteIfExists(link.toPath()) }.getOrDefault(false)
                    if (deleted && !existsNoFollow(link)) {
                        removed.add(tool)
                        log("Removed dead Poppler entry symlink after failed install: ${link.path}")
                    } else {
                        log("CRITICAL: could not remove dead Poppler entry symlink: ${link.path}")
                    }
                }
            }
        }.onFailure { log("cleanupDeadToolLinks failed: ${it.message}") }
        return removed
    }

    private fun installInner(
        filesDir: File,
        nativeDir: File,
        zipAsset: () -> InputStream,
        sha256Text: String,
        manifestText: String,
        replaceLink: (File, String) -> Boolean,
        log: (String) -> Unit,
        moveDirectory: (File, File) -> Unit,
        readLinkTarget: (File) -> String?,
    ): File? {
        val expectedSha = parseSha256Text(sha256Text) ?: run {
            log("invalid poppler-runtime.sha256")
            return null
        }
        val manifest = parseManifest(manifestText) ?: run {
            log("invalid poppler-runtime.manifest.json")
            return null
        }
        if (manifest.zipSha256 != expectedSha) {
            log("manifest zipSha256 does not match poppler-runtime.sha256")
            return null
        }
        if (!isPlainDir(filesDir) || !isPlainDir(nativeDir)) {
            log("filesDir or nativeDir is not a plain directory")
            return null
        }

        // Required protected native tools + shared wrapper must already exist in nativeDir.
        val nativeRequired = listOf(WRAPPER_LIB, "libpoppler.so") + NATIVE_TOOL_LIBS.values
        for (name in nativeRequired) {
            val f = File(nativeDir, name)
            if (isSymlink(f) || !f.isFile || !f.canExecute()) {
                log("required native file missing or not executable: $name")
                return null
            }
        }

        val rootDir = root(filesDir)
        val versionsDir = versionsRoot(filesDir)
        val binDir = File(filesDir, "bin")
        if (!ensurePlainDir(rootDir) || !ensurePlainDir(versionsDir) || !ensurePlainDir(binDir)) {
            log("files/poppler, versions or files/bin is occupied by symlink/non-directory")
            return null
        }

        val current = currentLink(filesDir)
        val wrapperTarget = File(nativeDir, WRAPPER_LIB).path
        val links = listOf(current) + TOOLS.map { File(binDir, it) }
        val targets = listOf(stableLinkTarget(expectedSha)) + TOOLS.map { wrapperTarget }

        val previousPresent = BooleanArray(links.size)
        val previousTargets = arrayOfNulls<String>(links.size)
        for (i in links.indices) {
            val link = links[i]
            previousPresent[i] = existsNoFollow(link)
            if (previousPresent[i] && !isSymlink(link)) {
                log("stable link path occupied by non-symlink: ${link.path}; refusing to overwrite")
                return null
            }
            if (previousPresent[i]) {
                val snapshot = runCatching { readLinkTarget(link) }.getOrNull()
                if (snapshot.isNullOrEmpty()) {
                    // Never start extraction and never risk deleting a pre-existing symlink we cannot read.
                    log("cannot snapshot existing symlink target before install: ${link.path}")
                    return null
                }
                previousTargets[i] = snapshot
            }
        }

        val versionDir = File(versionsDir, expectedSha)
        val currentTarget = previousTargets[0]

        // Idempotent fast path: current and all three bin links already point to a healthy, read-only version.
        if (isSymlink(current) && currentTarget == targets[0] &&
            verifyInstalledDir(versionDir, expectedSha, manifest, deepHash = false, requireReadOnly = true) &&
            TOOLS.indices.all { k ->
                val binLink = links[k + 1]
                isSymlink(binLink) && readLinkTarget(binLink) == wrapperTarget
            }
        ) {
            return versionDir
        }

        var staging: File? = null
        var quarantine: File? = null
        var placedNewVersion = false
        val switchedLinks = ArrayList<Int>()

        // Only clears the quarantine reference after a verified restore back to versionDir; never on failure.
        fun restoreReplacedVersionDir(): Boolean {
            val q = quarantine ?: return true
            if (!existsNoFollow(q)) {
                quarantine = null
                return true
            }
            val discard = File(versionsDir, ".discard-${UUID.randomUUID()}")
            if (placedNewVersion && existsNoFollow(versionDir)) {
                if (!runCatching { moveDirectory(versionDir, discard) }.isSuccess) {
                    log("CRITICAL: cannot move failed new version aside; quarantine kept at ${q.path}")
                    return false
                }
            }
            if (existsNoFollow(versionDir)) {
                if (existsNoFollow(discard)) ToolchainLinks.deleteTree(discard)
                log("CRITICAL: version path still occupied during quarantine restore; quarantine kept at ${q.path}")
                return false
            }
            if (runCatching { moveDirectory(q, versionDir) }.isSuccess && isPlainDir(versionDir) && !existsNoFollow(q)) {
                quarantine = null
                if (existsNoFollow(discard)) ToolchainLinks.deleteTree(discard)
                return true
            }
            log("CRITICAL: failed to restore quarantined version directory; quarantine kept at ${q.path}")
            return false
        }

        // Restores version storage to its exact pre-install state:
        // - if an existing versionDir was quarantined, discard failed new payload and restore quarantined bytes;
        // - if versionDir itself was newly created by this install, remove it so no failed/half-baked version remains.
        fun rollbackVersions(): Boolean {
            if (quarantine != null) return restoreReplacedVersionDir()
            if (placedNewVersion && existsNoFollow(versionDir)) {
                if (!isPlainDir(versionDir)) {
                    log("CRITICAL: newly placed version path is not a plain directory during rollback: ${versionDir.path}")
                    return false
                }
                runCatching { ToolchainLinks.deleteTree(versionDir) }
                if (existsNoFollow(versionDir)) {
                    log("CRITICAL: cannot remove failed new version directory ${versionDir.path}")
                    return false
                }
            }
            return true
        }

        // Rolls back links (reverse order) to their exact pre-install targets, or deletes links that were absent before.
        // Never deletes non-symlink occupants. Used for link-switch failure, post-switch failure and final verify failure.
        fun rollbackLinks(indices: List<Int>) {
            for (idx in indices.asReversed()) {
                val link = links[idx]
                if (previousPresent[idx]) {
                    val oldTarget = previousTargets[idx]
                    if (oldTarget != null) {
                        if (!runCatching { replaceLink(link, oldTarget) }.getOrDefault(false)) {
                            log("rollback failed for $link")
                        }
                    } else {
                        log("CRITICAL: missing previous link snapshot for $link; refusing to delete pre-existing symlink")
                    }
                } else if (isSymlink(link)) {
                    runCatching { Files.deleteIfExists(link.toPath()) }
                }
            }
        }

        try {
            var haveUsableVersionDir = false
            if (existsNoFollow(versionDir)) {
                if (!isPlainDir(versionDir)) {
                    log("version directory path is not a plain directory: $versionDir")
                    return null
                }
                haveUsableVersionDir = verifyInstalledDir(versionDir, expectedSha, manifest, deepHash = true)
            }

            if (!haveUsableVersionDir) {
                val stg = File(versionsDir, ".staging-${UUID.randomUUID()}")
                if (!stg.mkdir()) throw IllegalStateException("cannot create staging directory")
                staging = stg
                setPosix(stg, setOf(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE, PosixFilePermission.OWNER_EXECUTE))
                val payload = File(stg, "payload")
                if (!payload.mkdir() || !isPlainDir(payload)) throw IllegalStateException("cannot create payload dir")

                val archiveCopy = File(stg, "archive.zip")
                val zipDigest = MessageDigest.getInstance("SHA-256")
                var zipCount = 0L
                zipAsset().use { input ->
                    FileOutputStream(archiveCopy).use { output ->
                        val buf = ByteArray(32 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            if (n == 0) continue
                            zipCount += n
                            if (zipCount > manifest.zipBytes || zipCount > MAX_ZIP_BYTES) {
                                throw IllegalStateException("zip byte count exceeds manifest.zipBytes")
                            }
                            zipDigest.update(buf, 0, n)
                            output.write(buf, 0, n)
                        }
                    }
                }
                val zipHash = zipDigest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
                if (zipCount != manifest.zipBytes || zipHash != expectedSha) {
                    throw IllegalStateException("zip size or sha256 mismatch")
                }

                val seen = HashSet<String>()
                val payloadCanonical = payload.canonicalPath
                ZipFile(archiveCopy).use { zip ->
                    val entries = zip.entries()
                    val entryList = ArrayList<java.util.zip.ZipEntry>()
                    while (entries.hasMoreElements()) {
                        val entry = entries.nextElement()
                        entryList.add(entry)
                        if (entryList.size > manifest.files.size) throw IllegalStateException("too many zip entries")
                    }
                    if (entryList.size != manifest.files.size) throw IllegalStateException("zip entry count mismatch")

                    for (entry in entryList) {
                        val name = entry.name
                        if (entry.isDirectory || !safeRelativePath(name)) throw IllegalStateException("unsafe zip entry name")
                        val spec = manifest.files[name] ?: throw IllegalStateException("entry not in manifest: $name")
                        if (!seen.add(name)) throw IllegalStateException("duplicate zip entry: $name")
                        if (entry.size >= 0L && entry.size != spec.bytes) throw IllegalStateException("zip entry size header mismatch: $name")

                        val outFile = File(payload, name)
                        val canonical = outFile.canonicalPath
                        if (!canonical.startsWith(payloadCanonical + File.separator)) throw IllegalStateException("zip entry escapes payload dir")
                        val parent = outFile.parentFile ?: throw IllegalStateException("entry has no parent")
                        if (!parent.exists() && !parent.mkdirs()) throw IllegalStateException("cannot mkdir for $name")
                        if (!parent.canonicalPath.startsWith(payloadCanonical)) throw IllegalStateException("parent escaped payload dir")

                        val fileDigest = MessageDigest.getInstance("SHA-256")
                        var count = 0L
                        zip.getInputStream(entry).use { input ->
                            FileOutputStream(outFile).use { output ->
                                val buf = ByteArray(32 * 1024)
                                while (true) {
                                    val n = input.read(buf)
                                    if (n < 0) break
                                    if (n == 0) continue
                                    count += n
                                    if (count > spec.bytes) throw IllegalStateException("entry larger than manifest: $name")
                                    fileDigest.update(buf, 0, n)
                                    output.write(buf, 0, n)
                                }
                            }
                        }
                        val entryHash = fileDigest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) }
                        if (count != spec.bytes || entryHash != spec.sha256) {
                            throw IllegalStateException("entry sha256/size mismatch after extraction: $name")
                        }
                    }
                }
                if (seen != manifest.files.keys) throw IllegalStateException("zip file set differs from manifest.files")

                // Marker inside staging version payload, then verify whole tree byte-by-byte once more.
                val marker = File(payload, ".installed")
                marker.writeText("$expectedSha\n", Charsets.UTF_8)
                if (!verifyInstalledDir(payload, expectedSha, manifest, deepHash = true)) {
                    throw IllegalStateException("staged payload failed verification")
                }
                // Remove archive.zip before publication so only payload/ remains in staging.
                if (!archiveCopy.delete()) throw IllegalStateException("cannot remove staged archive copy")
                ToolchainLinks.makeFilesReadOnly(payload)
                if (!verifyInstalledDir(payload, expectedSha, manifest, deepHash = false, requireReadOnly = true)) {
                    throw IllegalStateException("staged payload not read-only after chmod")
                }

                if (existsNoFollow(versionDir)) {
                    val q = File(versionsDir, ".quarantine-${UUID.randomUUID()}")
                    moveDirectory(versionDir, q)
                    quarantine = q
                    moveDirectory(payload, versionDir) // throws -> outer catch restores quarantine (clears ref only on success)
                    placedNewVersion = true
                } else {
                    moveDirectory(payload, versionDir)
                    placedNewVersion = true
                }
                // Payload is now at final path; remove empty staging shell.
                if (staging != null && existsNoFollow(staging!!)) ToolchainLinks.deleteTree(staging!!)
                staging = null
            } else {
                // Reused an existing verified directory: make sure all files are non-writable.
                ToolchainLinks.makeFilesReadOnly(versionDir)
            }

            // Final pre-switch sanity: current and all bin targets must still be absent or symlinks.
            for (link in links) {
                if (existsNoFollow(link) && !isSymlink(link)) throw IllegalStateException("link target became non-symlink: $link")
            }

            var linksOk = true
            for (i in links.indices) {
                val ok = runCatching { replaceLink(links[i], targets[i]) }.getOrDefault(false)
                if (!ok) {
                    linksOk = false
                    break
                }
                switchedLinks += i
            }

            if (linksOk) {
                for (i in links.indices) {
                    val link = links[i]
                    if (!isSymlink(link) || readLinkTarget(link) != targets[i]) {
                        linksOk = false
                        break
                    }
                }
            }

            if (!linksOk) {
                log("switching Poppler stable links failed; rolling back ${switchedLinks.size} switched links")
                rollbackLinks(switchedLinks)
                // Restore quarantined original version directory if we replaced one at the same version path,
                // or drop a newly placed version dir that did not exist before this install.
                rollbackVersions()
                return null
            }

            // Verify the installed version directory AFTER switching links but BEFORE any destructive cleanup:
            // on failure, roll back both links and version state to pre-install state (quarantine and old versions untouched).
            if (!verifyInstalledDir(versionDir, expectedSha, manifest, deepHash = false)) {
                log("final installed directory verification failed; rolling back links and version to pre-install state")
                rollbackLinks(links.indices.toList())
                rollbackVersions()
                return null
            }

            // Final verification passed: only now drop quarantined previous invalid dir and old unused hex version dirs.
            // Cleanup is best-effort so an old-sibling cleanup failure cannot turn a verified switch into a half state.
            runCatching {
                quarantine?.let { q -> if (existsNoFollow(q)) ToolchainLinks.deleteTree(q) }
                quarantine = null

                val previousCurrentVersion = currentTarget
                    ?.takeIf { it.startsWith("versions/") }
                    ?.removePrefix("versions/")
                    ?.takeIf { '/' !in it && isHex64(it) }
                val keepVersions = setOf(expectedSha) + setOfNotNull(previousCurrentVersion)
                versionsDir.listFiles()?.forEach { entry ->
                    if (entry.name !in keepVersions && isHex64(entry.name) && isPlainDir(entry)) {
                        ToolchainLinks.deleteTree(entry)
                    }
                }
            }.onFailure { log("Poppler old version cleanup warning: ${it.message}") }

            return versionDir
        } catch (error: Throwable) {
            if (switchedLinks.isNotEmpty()) runCatching { rollbackLinks(links.indices.toList()) }
            runCatching { rollbackVersions() }
            throw error
        } finally {
            staging?.let { stg -> if (existsNoFollow(stg)) ToolchainLinks.deleteTree(stg) }
        }
    }
}

/** Minimal strict JSON parser (integers only, duplicate keys rejected, trailing text rejected). */
private class StrictJsonParser(private val text: String) {
    private var pos = 0

    private fun skipWs() {
        while (pos < text.length && text[pos] in charArrayOf(' ', '\n', '\r', '\t')) pos++
    }

    private fun expect(ch: Char) {
        skipWs()
        if (pos >= text.length || text[pos] != ch) throw IllegalArgumentException("expected '$ch' at $pos")
        pos++
    }

    fun parseObject(): Map<String, Any?> {
        val value = parseValue(0)
        skipWs()
        if (pos != text.length) throw IllegalArgumentException("trailing characters after JSON")
        @Suppress("UNCHECKED_CAST")
        return value as? Map<String, Any?> ?: throw IllegalArgumentException("root must be object")
    }

    private fun parseValue(depth: Int): Any? {
        require(depth <= 32) { "JSON nesting too deep" }
        skipWs()
        if (pos >= text.length) throw IllegalArgumentException("unexpected end of JSON")
        return when (text[pos]) {
            '{' -> parseObj(depth + 1)
            '[' -> parseArray(depth + 1)
            '"' -> parseString()
            't' -> { expectLiteral("true"); true }
            'f' -> { expectLiteral("false"); false }
            'n' -> { expectLiteral("null"); null }
            else -> parseLong()
        }
    }

    private fun expectLiteral(lit: String) {
        if (!text.startsWith(lit, pos)) throw IllegalArgumentException("bad literal at $pos")
        pos += lit.length
    }

    private fun parseObj(depth: Int): Map<String, Any?> {
        expect('{')
        val map = LinkedHashMap<String, Any?>()
        skipWs()
        if (pos < text.length && text[pos] == '}') { pos++; return map }
        while (true) {
            skipWs()
            if (pos >= text.length || text[pos] != '"') throw IllegalArgumentException("object key must be string")
            val key = parseString()
            if (map.containsKey(key)) throw IllegalArgumentException("duplicate JSON key")
            expect(':')
            map[key] = parseValue(depth + 1)
            skipWs()
            if (pos >= text.length) throw IllegalArgumentException("unterminated object")
            when (text[pos]) {
                ',' -> pos++
                '}' -> { pos++; return map }
                else -> throw IllegalArgumentException("expected ',' or '}' in object")
            }
        }
    }

    private fun parseArray(depth: Int): List<Any?> {
        expect('[')
        val list = ArrayList<Any?>()
        skipWs()
        if (pos < text.length && text[pos] == ']') { pos++; return list }
        while (true) {
            list.add(parseValue(depth + 1))
            skipWs()
            if (pos >= text.length) throw IllegalArgumentException("unterminated array")
            when (text[pos]) {
                ',' -> pos++
                ']' -> { pos++; return list }
                else -> throw IllegalArgumentException("expected ',' or ']' in array")
            }
        }
    }

    private fun parseLong(): Long {
        skipWs()
        val start = pos
        if (pos < text.length && text[pos] == '-') pos++
        if (pos >= text.length || text[pos] !in '0'..'9') throw IllegalArgumentException("invalid number at $start")
        if (text[pos] == '0' && pos + 1 < text.length && text[pos + 1] in '0'..'9') throw IllegalArgumentException("leading zero")
        while (pos < text.length && text[pos] in '0'..'9') pos++
        return text.substring(start, pos).toLong()
    }

    private fun parseString(): String {
        expect('"')
        val sb = StringBuilder()
        while (pos < text.length) {
            val c = text[pos++]
            when {
                c == '"' -> return sb.toString()
                c.code < 0x20 -> throw IllegalArgumentException("raw control char in string")
                c == '\\' -> {
                    if (pos >= text.length) throw IllegalArgumentException("unterminated escape")
                    when (val esc = text[pos++]) {
                        '"' -> sb.append('"')
                        '\\' -> sb.append('\\')
                        '/' -> sb.append('/')
                        'b' -> sb.append('\b')
                        'f' -> sb.append('\u000c')
                        'n' -> sb.append('\n')
                        'r' -> sb.append('\r')
                        't' -> sb.append('\t')
                        'u' -> {
                            if (pos + 4 > text.length) throw IllegalArgumentException("short unicode escape")
                            val hex = text.substring(pos, pos + 4)
                            if (!hex.all { it in "0123456789abcdefABCDEF" }) throw IllegalArgumentException("bad unicode escape")
                            sb.append(hex.toInt(16).toChar())
                            pos += 4
                        }
                        else -> throw IllegalArgumentException("unknown escape $esc")
                    }
                }
                else -> sb.append(c)
            }
        }
        throw IllegalArgumentException("unterminated string")
    }
}
