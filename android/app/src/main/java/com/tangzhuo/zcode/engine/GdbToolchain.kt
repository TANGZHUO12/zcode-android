package com.tangzhuo.zcode.engine

import android.content.Context
import android.util.Log
import java.io.File
import java.util.UUID

/**
 * 精简 GDB 18.1 的运行数据安装器（1.7.x）。
 *
 * 可执行的 GDB 本体是安装库目录里的 libzcgdb.so（由 tools/build-gdb.py 省掉 Python/Guile 后编出），
 * 这里只把它的数据包 assets/gdb/gdb-runtime.tar.xz 解到 files/gdb/<版本>/：
 *   share/gdb/syscalls 下的 XML 文件 —— catch syscall 用
 *   lib/libthread_db.so.1     —— GDB 运行时 dlopen 的 bionic 线程库
 *
 * 不建 files/bin 链接，不造 shell 函数：模型不能直接拿到 GDB 命令行；GDB 由主线登记的引擎侧
 * 调试 helper 以 nativeLibraryDir/libzcgdb.so 的绝对路径启动，文件访问由 libzcgdbfs.so 约束。
 *
 * 数据包没有符号链接/硬链接（和 GCC 包同一个原因：App 身份在 app_data_file 上建链接可能被 SELinux 拒），
 * 解压后全部设只读；解不开只记日志、不影响引擎启动，下次启动再试。
 *
 * P0-7 修复口径（与 EngineInstaller / GccToolchain 一致）：
 *  - `.installed` 必须是 NOFOLLOW 普通文件且三个数据锚点都在（软链/目录标记或缺锚点一律视为假完整，重解）；
 *  - 解压一律先进同父目录 staging，只读化与 marker 都在 staging 内完成并核对后才原子 rename 就位；
 *  - 失败/取消只清 staging，绝不提前删除旧 home、绝不使用跟随软链的 File.deleteRecursively；
 *  - 外部 `xz -dc | tar -xf - -C <staging>` 管道交给 [ExternalExtractRunner] 登记，停止时可连同孙进程一起回收。
 */
object GdbToolchain {
    private const val TAG = "GdbToolchain"
    private const val VERSION_ASSET = "gdb/gdb-version.txt"
    private const val RUNTIME_ASSET = "gdb/gdb-runtime.tar.xz"
    private const val MARKER = ".installed"

    /** 命中标记前必须存在的锚点（NOFOLLOW 普通文件）；缺任何一个即判假完整。 */
    internal val DATA_ANCHORS = listOf(
        "share/gdb/syscalls/aarch64-linux.xml",
        "share/gdb/syscalls/gdb-syscalls.dtd",
        "lib/libthread_db.so.1",
    )

    /** files/gdb/<gdb-runtime.tar.xz 的 sha256 前 16 位>。 */
    fun root(context: Context): File = File(context.filesDir, "gdb")

    private fun version(context: Context): String? = runCatching {
        context.assets.open(VERSION_ASSET).bufferedReader().use { it.readLine()?.trim()?.take(16) }
    }.getOrNull()?.takeIf { it.length == 16 }

    /** 安装包里带没带 GDB（以 libzcgdb.so 在不在为准）。 */
    fun shipped(context: Context): Boolean =
        File(context.applicationInfo.nativeLibraryDir, "libzcgdb.so").isFile

    /** 当前版本的 GDB 数据根目录；标记不是普通文件或锚点缺失返回 null。 */
    fun home(context: Context): File? {
        val current = version(context) ?: return null
        val home = File(root(context), current)
        return home.takeIf { isReadyHome(it) }
    }

    /** files/run/gdb-home：给主线拼 --data-directory / 沙箱 allow-read 用。 */
    fun homeMarker(context: Context): File = File(context.filesDir, "run/gdb-home")

    fun install(context: Context, cancelCheck: () -> Boolean = { false }): File? {
        if (!shipped(context)) return null
        val current = version(context) ?: run {
            Log.w(TAG, "assets/$VERSION_ASSET is missing or too short; GDB data is not installed")
            return null
        }
        return installInto(
            filesDir = context.filesDir,
            cacheDir = context.cacheDir,
            version = current,
            binDir = EnginePaths.binDir(context),
            openArchive = { context.assets.open(RUNTIME_ASSET) },
            cancelCheck = cancelCheck,
        )
    }

    /** 不依赖 Context 的生产安装核心（Context 入口与 JVM 单测共用同一份 staging/marker/取消实现）。 */
    internal fun installInto(
        filesDir: File,
        cacheDir: File,
        version: String,
        binDir: File,
        openArchive: () -> java.io.InputStream,
        cancelCheck: () -> Boolean = { false },
        onProcessStarted: ((Process) -> Unit)? = null,
    ): File? {
        if (!isSafeVersionName(version)) {
            Log.w(TAG, "refusing invalid GDB version name: $version")
            return null
        }
        val root = File(filesDir, "gdb")
        if (ToolchainLinks.isSymlink(root) || (ToolchainLinks.existsNoFollow(root) && !root.isDirectory)) {
            Log.w(TAG, "GDB root is not a plain directory: ${root.path}")
            return null
        }
        if (!root.isDirectory && !root.mkdirs()) return null

        // 清理上次进程被杀残留的 staging（NOFOLLOW 只删链接/目录自身）；正式版本目录绝不在这里提前删。
        root.listFiles()?.filter { it.name.startsWith(".staging-gdb-") }?.forEach { ToolchainLinks.deleteTree(it) }

        val home = File(root, version)
        if (isReadyHome(home)) {
            val hardened = runCatching { ToolchainLinks.makeFilesReadOnly(home, setOf(MARKER)); true }.getOrDefault(false)
            if (hardened) {
                writeHomeMarkerTo(File(filesDir, "run/gdb-home"), home)
                return home
            }
            Log.w(TAG, "GDB cached data contains unsafe entries; rebuilding via staging: ${home.path}")
        }

        val staging = File(root, ".staging-gdb-$version-${UUID.randomUUID()}")
        try {
            if (!staging.mkdirs()) {
                Log.w(TAG, "cannot create GDB staging directory ${staging.path}")
                return null
            }
            if (cancelCheck() || Thread.currentThread().isInterrupted) return null
            Log.i(TAG, "installing GDB data $version")

            val ok = runCatching {
                extractArchive(binDir, cacheDir, staging, openArchive, cancelCheck, onProcessStarted)
            }.onFailure { Log.w(TAG, "unpacking $RUNTIME_ASSET failed", it) }.getOrDefault(false)
            if (!ok || cancelCheck() || Thread.currentThread().isInterrupted) {
                Log.w(TAG, "unpacking $RUNTIME_ASSET failed or cancelled; keeping previous home if any")
                return null
            }
            if (!anchorsPresent(staging)) {
                Log.w(TAG, "GDB staged data missing anchors for $version; not publishing")
                return null
            }
            // 只读化与 NOFOLLOW/特殊文件检查都在 staging 内完成（makeFilesReadOnly 遇软链/非普通文件直接抛错）。
            val hardened = runCatching {
                ToolchainLinks.makeFilesReadOnly(staging, setOf(MARKER))
                true
            }.onFailure { Log.w(TAG, "making staged GDB data read-only failed: ${it.message}") }.getOrDefault(false)
            if (!hardened) return null

            // marker 写进 staging 并核对普通文件+内容后才允许发布；tar 自带 .installed 目录等会导致 writeText 抛错被捕获。
            val stagedMarker = File(staging, MARKER)
            val markerOk = runCatching {
                stagedMarker.writeText(version)
                ToolchainLinks.isPlainRegularFile(stagedMarker) && stagedMarker.readText() == version
            }.onFailure { Log.w(TAG, "writing staged GDB marker failed: ${it.message}") }.getOrDefault(false)
            if (!markerOk) {
                Log.w(TAG, "cannot write valid staged .installed marker for GDB $version")
                return null
            }
            if (cancelCheck() || Thread.currentThread().isInterrupted) return null

            if (!ToolchainLinks.replaceDirectory(staging, home)) {
                Log.w(TAG, "cannot publish staged GDB $version to ${home.path}")
                return null
            }
        } finally {
            // 已发布的 staging 已 rename 走；失败/取消时这里只清 staging，旧 home 原样未动。
            if (ToolchainLinks.existsNoFollow(staging)) ToolchainLinks.deleteTree(staging)
        }

        // 只有新版本成功原子就位后才清理别的旧版本目录（不碰 . 开头的 staging/backup，NOFOLLOW 不跟软链）。
        root.listFiles()?.filter { it.name != version && !it.name.startsWith(".") }?.forEach { ToolchainLinks.deleteTree(it) }
        writeHomeMarkerTo(File(filesDir, "run/gdb-home"), home)
        Log.i(TAG, "GDB ready at ${home.name}")
        return home
    }

    private fun isSafeVersionName(version: String): Boolean =
        version.length in 1..128 && version != "." && version != ".." &&
            version.all { it.isLetterOrDigit() || it == '.' || it == '_' || it == '-' }

    private fun isReadyHome(home: File): Boolean =
        ToolchainLinks.isPlainRegularFile(File(home, MARKER)) && anchorsPresent(home)

    private fun anchorsPresent(dir: File): Boolean =
        DATA_ANCHORS.all { ToolchainLinks.isPlainRegularFile(File(dir, it)) }

    /** 外部解压命令 `xz -dc | tar -xf - -C <destDir>` 由 ExternalExtractRunner.runTarXz 执行；[destDir] 由调用方传入 staging。 */
    private fun extractArchive(
        binDir: File,
        cacheDir: File,
        destDir: File,
        openArchive: () -> java.io.InputStream,
        cancelCheck: () -> Boolean,
        onProcessStarted: ((Process) -> Unit)?,
    ): Boolean = runCatching {
        val logFile = File(cacheDir, "gdb-extract.log")
        val ok = ExternalExtractRunner.runTarXz(
            binDir = binDir,
            logFile = logFile,
            destDir = destDir,
            openInput = openArchive,
            label = "gdb",
            shouldAbort = cancelCheck,
            onProcessStarted = onProcessStarted,
        )
        if (!ok) {
            Log.w(TAG, "unpacking $RUNTIME_ASSET failed or cancelled: ${logFile.takeIf { it.isFile }?.readText()?.takeLast(2000)}")
            return false
        }
        true
    }.onFailure { Log.w(TAG, "unpacking $RUNTIME_ASSET failed", it) }.getOrDefault(false)

    private fun writeHomeMarkerTo(marker: File, home: File) {
        runCatching {
            marker.parentFile?.mkdirs()
            val text = home.path + "\n"
            if (!marker.isFile || marker.readText() != text) marker.writeText(text)
        }.onFailure { Log.w(TAG, "writing ${marker.path} failed", it) }
    }
}
