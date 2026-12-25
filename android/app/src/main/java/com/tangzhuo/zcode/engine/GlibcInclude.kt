package com.tangzhuo.zcode.engine

import android.content.Context
import android.util.Log
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption
import java.util.UUID

/**
 * 外置工具 cc（1.7.4）编纯 C 库用的 glibc 头文件：把引擎包里的 `glibc-include/231.tar.xz`、`241.tar.xz`
 * 在设备上解到 `glibc-include/231/`、`glibc-include/241/`。
 *
 * 引擎包（assets/engine.zip）里带的是 tar.xz，解出来才是统一入口 cc 要的目录。引擎包随版本解到
 * files/engine/<版本>/，覆盖安装换了引擎版本会解出新的引擎目录、删掉旧目录，所以会自然重新解。
 * 每套解完留 `.installed` 标记，同一个引擎版本里只解一次。规则里的 cliPolicy.cc.glibcIncludes
 * 写的就是这两个目录（见 guard-rules.cjs），路径必须一字不差。
 *
 * 解压用 `files/bin/bash -c 'xz -dc | tar -xf - -C "$1"'`，和 [GccToolchain] 一样（xz 来自 files/bin 的链接，
 * tar 是系统的 toybox），整包从引擎目录流进 xz 的标准输入，不落临时文件。tar 按条目逐个写，所以只差大小写的
 * 文件（例如 linux/netfilter/xt_CONNMARK.h 和 xt_connmark.h）在安卓的大小写敏感文件系统上都会落盘；
 * 解完自检会确认关键头在、文件数符合 manifest、没有软链、只差大小写的一对都在、文件没有执行位。
 *
 * 失败只记日志、不抛异常，不影响引擎启动（和 Go / GCC / 前置检查一致）。每套只由外层 [installSuite] 统一做一次
 * staging → 自检（含 expected 文件数）→ harden → 写 marker → 原子 replaceDirectory，失败保留旧好目录。
 */
object GlibcInclude {
    private const val TAG = "GlibcInclude"
    private const val DIR = "glibc-include"
    private const val MARKER = ".installed"

    /** 与 engine/glibc-include/manifest.json 的 suites、cliPolicy.cc.glibcIncludes 的键一致。 */
    val SUITES = listOf("231", "241")

    /** 每套解出来的文件数（manifest.json 的 file_count），用于核对解压完整（不计入标记本身）。 */
    private val EXPECTED_FILES = mapOf("231" to 1355, "241" to 1444)

    /** 自检必须存在、且不是软链的关键头。 */
    val REQUIRED_HEADERS = listOf("stdio.h", "aarch64-linux-gnu/asm/errno.h")

    /** 只差大小写的一对：tar 逐条写，两个都要在，不能合并 / 覆盖。 */
    val CASE_PAIR = listOf("linux/netfilter/xt_CONNMARK.h", "linux/netfilter/xt_connmark.h")

    fun root(engineDir: File): File = File(engineDir, DIR)

    fun suiteDir(engineDir: File, suite: String): File = File(root(engineDir), suite)

    fun archive(engineDir: File, suite: String): File = File(root(engineDir), "$suite.tar.xz")

    fun marker(engineDir: File, suite: String): File = File(suiteDir(engineDir, suite), MARKER)

    /**
     * 把当前引擎目录里的两套头解到 `glibc-include/231/`、`glibc-include/241/`（每套只解一次）。
     * 在 [EngineInstaller.install] 里、files/bin 的 bash / xz 链接建好之后调用。
     * 任何一套失败都只记日志；两套互不影响，也不影响引擎启动。
     */
    fun install(context: Context, engineDir: File, cancelCheck: () -> Boolean = { false }) {
        installInto(engineDir, EnginePaths.binDir(context), context.cacheDir, cancelCheck)
    }

    /** 不依赖 Context 的生产安装核心：每套真实走单层 staging + 真实外部解压，返回每套是否已就绪/安装成功。 */
    internal fun installInto(
        engineDir: File,
        binDir: File,
        cacheDir: File,
        cancelCheck: () -> Boolean = { false },
        log: (String, Throwable?) -> Unit = { message, error -> if (error != null) Log.w(TAG, message, error) else Log.i(TAG, message) },
        suites: List<String> = SUITES,
    ): Map<String, Boolean> {
        val results = LinkedHashMap<String, Boolean>()
        for (suite in suites) {
            results[suite] = runCatching {
                installSuite(
                    engineDir,
                    suite,
                    extract = { source, targetDir -> extractArchiveInto(source, targetDir, binDir, cacheDir, suite, cancelCheck) },
                    log = log,
                    cancelCheck = cancelCheck,
                )
            }.onFailure { log("installing glibc headers $suite failed", it) }.getOrDefault(false)
        }
        return results
    }

    /** 纯逻辑部分（单测直接调）：逐个套安装，单套抛异常也吞掉记日志，绝不向外抛。 */
    internal fun installSuites(
        engineDir: File,
        suites: List<String> = SUITES,
        extract: (suite: String, archive: File, dir: File) -> Boolean,
        log: (String, Throwable?) -> Unit = { _, _ -> },
        cancelCheck: () -> Boolean = { false },
    ) {
        for (suite in suites) {
            runCatching {
                installSuite(
                    engineDir,
                    suite,
                    extract = { archive, dir -> extract(suite, archive, dir) },
                    log = log,
                    cancelCheck = cancelCheck,
                )
            }.onFailure { log("installing glibc headers $suite failed", it) }
        }
    }

    /**
     * 解一套（P0-7 单层 staging）：
     *  1. `.installed` 必须是 NOFOLLOW 普通文件且 [checkForSuite]（含 expected 文件数）通过才命中缓存，否则重解；
     *  2. 只有外层 [installSuite] 建 staging 并负责发布：[extract] 只负责把压缩包内容写进传入的 staging 目录，
     *     失败/取消只清 staging，绝不提前删除旧正式目录；
     *  3. 自检（含 expected 文件数）、harden（去执行位+只读）和 `.installed` 写入全部在 staging 里完成并核对通过，
     *     最后才 `replaceDirectory` 原子替换正式目录。
     */
    internal fun installSuite(
        engineDir: File,
        suite: String,
        extract: (archive: File, dir: File) -> Boolean,
        log: (String, Throwable?) -> Unit = { _, _ -> },
        cancelCheck: () -> Boolean = { false },
    ): Boolean {
        val dir = suiteDir(engineDir, suite)
        val source = archive(engineDir, suite)
        val installedMarker = marker(engineDir, suite)

        if (ToolchainLinks.isPlainRegularFile(installedMarker)) {
            val existing = runCatching { checkForSuite(suite, dir) }
                .getOrElse { CheckResult(0, listOf("self-check failed: ${it.message ?: it}")) }
            if (existing.problems.isEmpty()) return true
            log("glibc headers $suite marker present but self-check failed (${existing.problems.joinToString("; ")}); reinstalling", null)
        }
        if (!source.isFile) {
            if (root(engineDir).exists()) log("glibc headers $suite: archive missing (${source.path})", null)
            return false
        }

        val parentDir = dir.parentFile ?: return false
        if (ToolchainLinks.isSymlink(parentDir) || (ToolchainLinks.existsNoFollow(parentDir) && !parentDir.isDirectory)) {
            log("glibc headers root is not a plain directory: ${parentDir.path}", null)
            return false
        }
        if (!parentDir.isDirectory && !parentDir.mkdirs()) return false
        // 清理上次进程被杀残留的 staging（NOFOLLOW），绝不动正式 suite 目录。
        parentDir.listFiles()?.filter { it.name.startsWith(".staging-glibc-") }?.forEach { ToolchainLinks.deleteTree(it) }

        val staging = File(parentDir, ".staging-glibc-$suite-${UUID.randomUUID()}")
        try {
            if (!staging.mkdirs()) {
                log("cannot create staging directory for glibc headers $suite", null)
                return false
            }
            if (cancelCheck() || Thread.currentThread().isInterrupted) return false
            log("installing glibc headers $suite", null)

            var extractError: Throwable? = null
            val ok = try {
                extract(source, staging)
            } catch (t: Throwable) {
                extractError = t
                false
            }
            if (!ok || cancelCheck() || Thread.currentThread().isInterrupted) {
                log("unpacking ${source.name} failed or cancelled; engine startup is not affected", extractError)
                return false
            }

            val checked = runCatching { checkForSuite(suite, staging) }
                .getOrElse { CheckResult(0, listOf("self-check failed: ${it.message ?: it}")) }
            if (checked.problems.isNotEmpty()) {
                log("glibc headers $suite self-check failed, not writing marker: ${checked.problems.joinToString("; ")}", null)
                return false
            }

            // 资源目录：文件一律只读、不给执行位；harden 失败不写标记、不发布。
            val hardened = runCatching { harden(staging) }
                .onFailure { log("making glibc headers $suite read-only failed", it) }
                .getOrDefault(false)
            if (!hardened) {
                log("making glibc headers $suite read-only failed", null)
                return false
            }

            val stagedMarker = File(staging, MARKER)
            val markerWritten = runCatching {
                stagedMarker.writeText(suite)
                ToolchainLinks.isPlainRegularFile(stagedMarker) && stagedMarker.readText() == suite
            }.onFailure { log("writing ${installedMarker.path} failed", it) }.getOrDefault(false)
            if (!markerWritten) {
                log("writing ${installedMarker.path} failed", null)
                return false
            }
            if (cancelCheck() || Thread.currentThread().isInterrupted) return false

            if (!ToolchainLinks.replaceDirectory(staging, dir)) {
                log("cannot publish staged glibc headers $suite to ${dir.path}", null)
                return false
            }
            log("glibc headers $suite installed (${checked.files} files)", null)
            return true
        } finally {
            // 已发布时 staging 已 rename 不存在；失败/取消时只清 staging，正式旧目录未动。
            if (ToolchainLinks.existsNoFollow(staging)) ToolchainLinks.deleteTree(staging)
        }
    }

    /** 解出来的文件：去掉执行位、设成只读；目录保持可进入。返回是否整棵完成（任何软链/特殊文件/权限未生效均 false）。 */
    private fun harden(dir: File): Boolean {
        if (!dir.isDirectory || ToolchainLinks.isSymlink(dir)) return false
        var ok = true
        val stream = try {
            Files.walk(dir.toPath())
        } catch (_: Throwable) {
            return false
        }
        try {
            val iterator = stream.iterator()
            while (iterator.hasNext()) {
                val path = iterator.next()
                if (path == dir.toPath()) continue
                if (Files.isSymbolicLink(path)) {
                    ok = false
                    continue
                }
                if (Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) {
                    val file = path.toFile()
                    file.setExecutable(false, false)
                    file.setReadOnly()
                    if (file.canExecute() || file.canWrite()) ok = false
                } else if (!Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) {
                    ok = false // 管道/设备等特殊文件不接受
                }
            }
        } catch (_: Throwable) {
            return false
        } finally {
            stream.close()
        }
        return ok
    }

    /** 自检的结果：文件数（不算 .installed）和问题清单。 */
    internal data class CheckResult(val files: Int, val problems: List<String>)

    /**
     * 生产自检：在结构自检 [selfCheck] 之上核对 manifest 的 expected 文件数（[selfCheck] 本身只查结构供细粒度单测）。
     * 缓存命中与新解 staging 都必须过这一份。
     */
    private fun checkForSuite(suite: String, dir: File): CheckResult {
        val base = selfCheck(dir)
        val expected = EXPECTED_FILES[suite] ?: return base
        if (base.files == expected) return base
        return CheckResult(base.files, base.problems + "expected $expected files, found ${base.files}")
    }

    /** 结构自检：目录存在、关键头在、没有软链、只差大小写的一对都在；不改也不删文件。 */
    internal fun selfCheck(dir: File): CheckResult {
        val problems = mutableListOf<String>()
        if (!dir.isDirectory || ToolchainLinks.isSymlink(dir)) return CheckResult(0, listOf("directory missing or symlink: ${dir.path}"))
        fun regular(rel: String) = Files.isRegularFile(File(dir, rel).toPath(), LinkOption.NOFOLLOW_LINKS)
        for (rel in REQUIRED_HEADERS) if (!regular(rel)) problems += "missing $rel"
        for (rel in CASE_PAIR) if (!regular(rel)) problems += "missing case-sensitive file $rel"
        val root = dir.toPath()
        val markerPath = File(dir, MARKER).toPath()
        var files = 0
        var links = 0
        val stream = try {
            Files.walk(root)
        } catch (t: Throwable) {
            return CheckResult(0, problems + "cannot walk tree: ${t.message ?: t}")
        }
        try {
            val iterator = stream.iterator()
            while (iterator.hasNext()) {
                val path = iterator.next()
                if (path == root) continue
                if (Files.isSymbolicLink(path)) {
                    links++
                    if (links <= 5) problems += "symlink present: ${root.relativize(path)}"
                } else if (Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS) && path != markerPath) {
                    files++
                }
            }
        } catch (t: Throwable) {
            problems += "walk failed: ${t.message ?: t}"
        } finally {
            stream.close()
        }
        if (links > 5) problems += "and ${links - 5} more symlinks"
        return CheckResult(files, problems)
    }

    /** 真实外部解压（无内层 staging、不自行发布）：只把 [source] 解进外层给定的 [targetDir]（即 staging）。 */
    private fun extractArchiveInto(
        source: File,
        targetDir: File,
        binDir: File,
        cacheDir: File,
        suite: String,
        cancelCheck: () -> Boolean,
    ): Boolean = runCatching {
        val logFile = File(cacheDir, "glibc-extract-$suite.log")
        val ok = ExternalExtractRunner.runTarXz(
            binDir = binDir,
            logFile = logFile,
            destDir = targetDir,
            openInput = { source.inputStream() },
            label = "glibc-$suite",
            shouldAbort = cancelCheck,
        )
        if (!ok) {
            val tail = logFile.takeIf { it.isFile }?.readText()?.takeLast(2000)
            Log.w(TAG, "unpacking ${source.path} failed or cancelled: $tail")
        }
        ok
    }.getOrDefault(false)
}
