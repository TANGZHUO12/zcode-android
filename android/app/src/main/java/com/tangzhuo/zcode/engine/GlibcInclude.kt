package com.tangzhuo.zcode.engine

import android.content.Context
import android.util.Log
import java.io.File
import java.nio.file.Files
import java.nio.file.LinkOption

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
 * 解完自检会确认关键头在、没有软链、只差大小写的一对都在、文件没有执行位。
 *
 * 失败只记日志、不抛异常，不影响引擎启动（和 Go / GCC / 前置检查一致）。
 */
object GlibcInclude {
    private const val TAG = "GlibcInclude"
    private const val DIR = "glibc-include"
    private const val MARKER = ".installed"

    /** 与 engine/glibc-include/manifest.json 的 suites、cliPolicy.cc.glibcIncludes 的键一致。 */
    val SUITES = listOf("231", "241")

    /** 每套解出来的文件数（manifest.json 的 file_count），只用来核对解压是否完整。 */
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
    fun install(context: Context, engineDir: File) {
        installSuites(
            engineDir,
            extract = { suite, source, dir -> extract(context, suite, source, dir) },
            log = { message, error -> if (error != null) Log.w(TAG, message, error) else Log.i(TAG, message) },
        )
    }

    /** 纯逻辑部分（单测直接调）：逐个套安装，单套抛异常也吞掉记日志，绝不向外抛。 */
    internal fun installSuites(
        engineDir: File,
        suites: List<String> = SUITES,
        extract: (suite: String, archive: File, dir: File) -> Boolean,
        log: (String, Throwable?) -> Unit = { _, _ -> },
    ) {
        for (suite in suites) {
            runCatching {
                installSuite(engineDir, suite, extract = { archive, dir -> extract(suite, archive, dir) }, log = log)
            }.onFailure { log("installing glibc headers $suite failed", it) }
        }
    }

    /** 解一套：检查标记 → 清目标目录 → 解压 → 去执行位 / 只读 → 写标记 → 自检。返回是否已解出来。 */
    internal fun installSuite(
        engineDir: File,
        suite: String,
        extract: (archive: File, dir: File) -> Boolean,
        log: (String, Throwable?) -> Unit = { _, _ -> },
    ): Boolean {
        val dir = suiteDir(engineDir, suite)
        val source = archive(engineDir, suite)
        if (marker(engineDir, suite).isFile) return true
        if (!source.isFile) {
            if (root(engineDir).exists()) log("glibc headers $suite: archive missing (${source.path})", null)
            return false
        }
        log("installing glibc headers $suite", null)
        dir.deleteRecursively()
        dir.mkdirs()
        val ok = runCatching { extract(source, dir) }
            .onFailure { log("unpacking ${source.name} failed", it) }
            .getOrDefault(false)
        if (!ok) {
            // 半截目录留着会让 cc 看到缺头的目录；删掉，下次启动再试（和 GccToolchain 一样）。
            dir.deleteRecursively()
            log("unpacking ${source.name} failed; engine startup is not affected", null)
            return false
        }
        // 资源目录：文件一律只读、不给执行位（和 GccToolchain / GoToolchain / BuildToolsInstaller 一致）。
        runCatching { harden(dir) }.onFailure { log("making glibc headers $suite read-only failed", it) }
        runCatching { marker(engineDir, suite).writeText(suite) }
            .onFailure { log("writing ${marker(engineDir, suite).path} failed", it) }
        // 自检只记日志、不删已解出来的东西：树留着，cc 至少还能按缺什么报什么。
        val checked = runCatching { selfCheck(dir) }
            .getOrElse { CheckResult(0, listOf("self-check failed: ${it.message ?: it}")) }
        val expected = EXPECTED_FILES[suite]
        val problems = checked.problems.toMutableList()
        if (expected != null && checked.files != expected) problems += "expected $expected files, found ${checked.files}"
        if (problems.isEmpty()) {
            log("glibc headers $suite installed (${checked.files} files)", null)
        } else {
            log("glibc headers $suite self-check: ${problems.joinToString("; ")}", null)
        }
        return true
    }

    /** 解出来的文件：去掉执行位、设成只读；目录保持可进入（只有文件不能有执行位）。 */
    private fun harden(dir: File) {
        val stream = Files.walk(dir.toPath())
        try {
            stream.forEach { path ->
                if (Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) {
                    val file = path.toFile()
                    file.setExecutable(false, false)
                    file.setReadOnly()
                }
            }
        } finally {
            stream.close()
        }
    }

    /** 自检的结果：文件数（不算 .installed）和问题清单。 */
    internal data class CheckResult(val files: Int, val problems: List<String>)

    /** 目录存在、关键头在、没有软链、只差大小写的一对都在；问题返回给调用方记日志，不改文件。 */
    internal fun selfCheck(dir: File): CheckResult {
        val problems = mutableListOf<String>()
        if (!dir.isDirectory) return CheckResult(0, listOf("directory missing: ${dir.path}"))
        fun regular(rel: String) = Files.isRegularFile(File(dir, rel).toPath(), LinkOption.NOFOLLOW_LINKS)
        for (rel in REQUIRED_HEADERS) if (!regular(rel)) problems += "missing $rel"
        for (rel in CASE_PAIR) if (!regular(rel)) problems += "missing case-sensitive file $rel"
        val root = dir.toPath()
        val markerPath = File(dir, MARKER).toPath()
        var files = 0
        var links = 0
        val stream = Files.walk(root)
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
        } finally {
            stream.close()
        }
        if (links > 5) problems += "and ${links - 5} more symlinks"
        return CheckResult(files, problems)
    }

    /** `bash -c 'xz -dc | tar -xf - -C <dir>'`，整包从引擎目录流进 xz 的标准输入。 */
    private fun extract(context: Context, suite: String, archive: File, dir: File): Boolean {
        val bin = EnginePaths.binDir(context)
        val logFile = File(context.cacheDir, "glibc-extract-$suite.log")
        val process = ProcessBuilder(
            File(bin, "bash").path, "-c", "xz -dc | tar -xf - -C \"$1\"", "glibc-extract", dir.path,
        )
            .redirectErrorStream(true)
            .redirectOutput(logFile)
            .apply { environment()["PATH"] = "${bin.path}:/system/bin:/system/xbin" }
            .start()
        var copyError: Throwable? = null
        try {
            archive.inputStream().use { input ->
                process.outputStream.use { output -> input.copyTo(output) }
            }
        } catch (error: Throwable) {
            copyError = error
        }
        val exit = process.waitFor()
        if (exit != 0 || copyError != null) {
            val tail = logFile.takeIf { it.isFile }?.readText()?.takeLast(2000)
            if (copyError != null) {
                Log.w(TAG, "unpacking ${archive.path} failed (tar exit $exit): $tail", copyError)
            } else {
                Log.w(TAG, "unpacking ${archive.path} failed (tar exit $exit): $tail")
            }
            return false
        }
        return true
    }
}
