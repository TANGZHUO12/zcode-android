package com.tangzhuo.zcode.engine

import android.content.Context
import android.system.Os
import android.util.Log
import java.io.File
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

/**
 * GCC 16.2.0 工具链（1.6.0；用户 2026-12-09 定：交叉编好、真机验证过的 GCC 进安装包）。
 *
 * 和 [GoToolchain] 是同一种摆法，但数据不是 zip 是 tar.xz（app 自带 files/bin/xz，所以用 xz；手机上 toybox 的
 * `tar -J` 会去 exec 外部 xz，探针里没有，正式 App 有）：
 *  - 要执行的 12 个程序（gcc、g++、cc1、cc1plus、collect2、as、ld、nm、strip、objcopy、gcc-ar、gcc-ranlib）以
 *    lib*.so 的名字在安装库目录里（tools/pack-gcc-toolchain.py 打的）；
 *  - 头文件、crt、libgcc、sysroot 在 assets/gcc/gcc-runtime.tar.xz 里，首次启动解到 files/gcc/<版本>/，
 *    设成只读，留一个 .installed 标记；每个版本只解一次，换了版本把旧的删掉。
 *
 * 为什么数据包必须无硬链接：普通 App 身份在 app_data_file 上建硬链接会被 SELinux 拒绝（真机探针 §3.1），解压直接失败。
 * 打包脚本已经把链接展开成普通文件，这里只管解。
 *
 * 解压用 `files/bin/bash -c 'xz -dc | tar -xf - -C <目录>'`：xz 是 Asset 里的 xz？不是——是 1.5.8 就带在
 * files/bin 里的那个（tools/fetch-build-tools.py，符号链接到 libxzbin.so）；tar 是系统的 toybox。PATH 带着
 * files/bin，所以脚本里直接写 xz / tar 就行。整包从 assets 流进 xz 的标准输入，不落临时文件。
 *
 * 解出来的这棵树只是「资源」：里面没有任何要执行的东西（bin/、libexec/、aarch64-linux-android/bin/ 打包时就去掉了）。
 * GCC 驱动靠 realpath(argv[0]) 推前缀，推不到 files/ 这里，所以编译时那 5 个 -B / --sysroot / -isystem 必须显式给，
 * 见 engine/gcc-tools.mjs。CMake 的 zc-gcc/zc-g++ 与 shell 的 gcc/g++ 入口统一读 files/gcc/current 稳定视图；
 * files/run/gcc-home 只作为旧安装的兼容记录保留，写入失败会回滚 current，不让两个入口分裂。
 *
 * 失败只记日志、不阻塞引擎启动：GCC 用不了不该把 ZCode 本身也拖死。
 */
object GccToolchain {
    private const val TAG = "GccToolchain"
    private const val VERSION_ASSET = "gcc/gcc-version.txt"
    private const val RUNTIME_ASSET = "gcc/gcc-runtime.tar.xz"

    /** files/bin 里的命令名 → 安装库目录里的程序。名字和文件名对应关系见 tools/pack-gcc-toolchain.py。 */
    private val PROGRAMS = listOf(
        "gcc" to "libzcgcc.so",
        "g++" to "libzcgpp.so",
        "cc1" to "libzccc1.so",
        "cc1plus" to "libzccc1plus.so",
        "collect2" to "libzccollect2.so",
        "as" to "libzcas.so",
        "ld" to "libzcld.so",
        "nm" to "libzcnm.so",
        "strip" to "libzcstrip.so",
        "objcopy" to "libzcobjcopy.so",
        // GCC 自带的 binutils ar / ranlib。PATH 上的 ar / ranlib 还是 TinyCC 工程的那个（libzcar.so），不覆盖。
        "gcc-ar" to "libzcgccar.so",
        "gcc-ranlib" to "libzcgccranlib.so",
    )

    /** 解压出来的版本；安装库里没有 libzcgcc.so 的包（老包）返回 null。 */
    private fun version(context: Context): String? = runCatching {
        context.assets.open(VERSION_ASSET).bufferedReader().use { it.readLine()?.trim()?.take(16) }
    }.getOrNull()?.takeIf { it.length == 16 }

    fun root(context: Context): File = File(context.filesDir, "gcc")

    /** 安装包里带没带 GCC（以 libzcgcc.so 在不在为准）。 */
    fun shipped(context: Context): Boolean = File(context.applicationInfo.nativeLibraryDir, "libzcgcc.so").exists()

    /** 当前版本的 GCC 根目录（优先解析 files/gcc/current 稳定视图）；没装或没解压过返回 null。 */
    fun home(context: Context): File? {
        val link = currentLink(context)
        if (ToolchainLinks.isSymlink(link)) {
            val target = ToolchainLinks.linkTarget(link)?.let { File(root(context), it) }
            if (target != null && target.isDirectory && File(target, ".installed").isFile) return target
        }
        val current = version(context) ?: return null
        val home = File(root(context), current)
        return home.takeIf { File(it, ".installed").isFile }
    }

    /** 写 files/run/gcc-home（兼容旧安装；内容没变就不动，拒绝软链）。 */
    fun homeMarker(context: Context): File = homeMarker(context.filesDir)

    internal fun homeMarker(filesDir: File): File = File(filesDir, "run/gcc-home")

    /** 稳定视图 files/gcc/current：指向当前版本目录（相对软链，内容就是版本名）。所有入口都读它。 */
    fun currentLink(context: Context): File = currentLink(context.filesDir)

    fun currentLink(filesDir: File): File = File(filesDir, "gcc/current")

    internal data class Prepared(val home: File, val readOnlyFiles: Int)

    /** 命中 `.installed` 前也必须存在的锚点（缺失说明是假完整或文件被删，必须重解）。 */
    internal val DATA_ANCHORS = listOf(
        "lib/gcc/aarch64-linux-android/16/libgcc.a",
        "sysroot/include/stdio.h",
    )

    internal fun dataAnchorsPresent(dir: File): Boolean = DATA_ANCHORS.all { File(dir, it).isFile }

    /**
     * 测试和安装共用的核心：准备版本目录 files/gcc/<版本>/（第一次解压、写 .installed、设只读），
     * 但不切换 current、不删旧版本——由调用方在成功后切换。
     * P0-7：命中 `.installed` 必须是普通文件且锚点齐全；解压先进 staging，写标记、只读化、核对锚点全在 staging 完成后
     * 才原子就位；失败/取消清 staging，返回 null，旧版本目录与 current 不受影响，下次可恢复。
     */
    internal fun prepareData(filesDir: File, version: String, extractData: (File) -> Boolean): Prepared? =
        prepareDataCancellable(filesDir, version, { false }, extractData)

    internal fun prepareDataCancellable(
        filesDir: File,
        version: String,
        cancelCheck: () -> Boolean,
        extractData: (File) -> Boolean,
    ): Prepared? {
        if (version.isEmpty() || version == "." || version == "..") return null
        val root = File(filesDir, "gcc")
        // 拒绝沿父软链/非目录写入或删除：files/gcc 本身必须是真实目录，不能是软链或普通文件。
        if (ToolchainLinks.isSymlink(root)) {
            Log.w(TAG, "files/gcc is a symlink; refusing to install GCC data")
            return null
        }
        if (root.exists() && !root.isDirectory) {
            Log.w(TAG, "files/gcc is not a directory; refusing to install GCC data")
            return null
        }
        if (!root.isDirectory && !root.mkdirs()) {
            Log.w(TAG, "cannot create files/gcc; GCC data is not installed")
            return null
        }
        if (ToolchainLinks.isSymlink(root) || !root.isDirectory) {
            Log.w(TAG, "files/gcc is not a plain directory; refusing to install GCC data")
            return null
        }
        val home = File(root, version)
        val marker = File(home, ".installed")
        if (marker.isFile && dataAnchorsPresent(home)) {
            val count = try {
                ToolchainLinks.makeFilesReadOnly(home, setOf(".installed"))
            } catch (error: Throwable) {
                Log.w(TAG, "GCC data $version contains a symlink or unsafe entry: ${error.message}")
                return null
            }
            return Prepared(home, count)
        }
        if (marker.exists() && !marker.isFile) {
            Log.w(TAG, "GCC marker $marker is not a regular file; re-extracting")
        } else if (marker.isFile && !dataAnchorsPresent(home)) {
            Log.w(TAG, "GCC marker present but anchors missing under $home; re-extracting")
        }
        Log.i(TAG, "installing GCC $version")
        val staging = File(root, ".staging-gcc-$version-${UUID.randomUUID()}")
        try {
            ToolchainLinks.deleteTree(staging)
            if (!staging.mkdirs()) {
                Log.w(TAG, "cannot create staging dir $staging")
                return null
            }
            val ok = runCatching { extractData(staging) }
                .onFailure { Log.w(TAG, "extracting GCC $version failed: ${it.message}") }
                .getOrDefault(false)
            if (!ok || cancelCheck() || Thread.currentThread().isInterrupted) {
                Log.w(TAG, "GCC $version extraction failed or cancelled")
                return null
            }
            val stagedMarker = File(staging, ".installed")
            val markerOk = runCatching {
                stagedMarker.writeText(version)
                stagedMarker.isFile
            }.getOrDefault(false)
            if (!markerOk) {
                Log.w(TAG, "cannot write .installed marker in staging for GCC $version")
                return null
            }
            val count = try {
                ToolchainLinks.makeFilesReadOnly(staging, setOf(".installed"))
            } catch (error: Throwable) {
                Log.w(TAG, "GCC data $version contains a symlink or unsafe entry: ${error.message}")
                return null
            }
            if (!dataAnchorsPresent(staging)) {
                Log.w(TAG, "GCC staged anchors missing for $version; not publishing")
                return null
            }
            if (!ToolchainLinks.replaceDirectory(staging, home)) {
                Log.w(TAG, "cannot publish staged GCC $version to ${home.path}")
                return null
            }
            Log.i(TAG, "GCC $version installed")
            return Prepared(home, count)
        } finally {
            if (staging.exists() || ToolchainLinks.isSymlink(staging)) ToolchainLinks.deleteTree(staging)
        }
    }

    /** 原子切换 files/gcc/current → 当前版本目录（相对目标就是版本名）；已有普通文件/目录不覆盖。 */
    internal fun switchCurrent(filesDir: File, home: File): Boolean {
        val link = currentLink(filesDir)
        if (ToolchainLinks.isSymlink(link) && ToolchainLinks.linkTarget(link) == home.name) return true
        return ToolchainLinks.replace(link, home.name)
    }

    /**
     * 清掉旧版本目录。只留下 [keep]；遇到 `current` 软链或任何软链只删链接本身、绝不跟随，
     * 所以不会误删 current 指向的目录或外部文件。返回删除的条目数。
     */
    internal fun cleanupOldVersions(root: File, keep: String): Int {
        if (!root.isDirectory || ToolchainLinks.isSymlink(root)) return 0
        var removed = 0
        for (entry in root.listFiles().orEmpty()) {
            if (entry.name == keep || entry.name == "current") continue
            if (ToolchainLinks.deleteTree(entry)) removed++
        }
        return removed
    }

    /**
     * 切换 current 并写兼容 marker；任一步失败都把 current 回滚到旧目标，保留旧可用状态。
     * [switchCurrent] / [writeMarker] 可注入用于测试失败分支。成功才清理旧版本并返回 home。
     */
    internal fun activate(
        filesDir: File,
        home: File,
        switchCurrent: (File, File) -> Boolean = ::switchCurrent,
        writeMarker: (File, File) -> Boolean = ::writeHomeMarker,
    ): File? {
        val link = currentLink(filesDir)
        val previous = if (ToolchainLinks.isSymlink(link)) ToolchainLinks.linkTarget(link) else null
        if (!switchCurrent(filesDir, home)) {
            Log.w(TAG, "cannot update ${link.path}; keeping the previous GCC state")
            return null
        }
        if (!writeMarker(filesDir, home)) {
            Log.w(TAG, "cannot write ${homeMarker(filesDir).path}; rolling back ${link.path}")
            val rolledBack = if (previous != null) {
                ToolchainLinks.replace(link, previous)
            } else if (ToolchainLinks.isSymlink(link)) {
                runCatching { link.delete() }.getOrDefault(false)
            } else {
                true
            }
            if (!rolledBack) Log.w(TAG, "rolling back ${link.path} failed")
            return null
        }
        val removed = cleanupOldVersions(File(filesDir, "gcc"), home.name)
        Log.i(TAG, "GCC current switched to ${home.name} (removed $removed old versions)")
        return home
    }

    /**
     * 解压（第一次）、设成只读、建好符号链接、切换 files/gcc/current、写下数据目录的位置。返回 GCC 根目录；
     * 安装包里没带 GCC 时返回 null。解压/切换/marker 失败都返回 null（只记日志），旧版本与 current 原样保留，下次启动再试。
     */
    fun install(context: Context, cancelCheck: () -> Boolean = { false }): File? {
        if (!shipped(context)) return null
        val current = version(context) ?: run {
            Log.w(TAG, "assets/$VERSION_ASSET is missing or too short; GCC is not installed")
            return null
        }
        val prepared = prepareDataCancellable(context.filesDir, current, cancelCheck) { home -> extract(context, home, cancelCheck) } ?: return null
        val home = prepared.home
        linkPrograms(context, home)
        val activated = activate(context.filesDir, home) ?: return null
        Log.i(TAG, "GCC ready at ${activated.name} (${prepared.readOnlyFiles} files made read-only)")
        return activated
    }

    /** `bash -c 'xz -dc | tar -xf - -C <home>'`，整包从 assets 流进 xz 的标准输入；[home] 由 prepareData 传入 staging。 */
    private fun extract(context: Context, home: File, cancelCheck: () -> Boolean = { false }): Boolean = runCatching {
        val bin = EnginePaths.binDir(context)
        val logFile = File(context.cacheDir, "gcc-extract.log")
        val ok = ExternalExtractRunner.runTarXz(
            binDir = bin,
            logFile = logFile,
            destDir = home,
            openInput = { context.assets.open(RUNTIME_ASSET) },
            label = "gcc",
            shouldAbort = cancelCheck,
        )
        if (!ok) {
            Log.w(TAG, "unpacking $RUNTIME_ASSET failed or cancelled: ${logFile.takeIf { it.isFile }?.readText()?.takeLast(2000)}")
            return false
        }
        // tar 退出 0 也核对一眼关键文件：assets 被改坏时不要让后面每一步都报莫名其妙的错。
        for (rel in arrayOf("lib/gcc/aarch64-linux-android/16/libgcc.a", "sysroot/lib/libc.so", "sysroot/include/stdio.h")) {
            if (!File(home, rel).isFile) {
                Log.w(TAG, "$rel is missing after unpacking $RUNTIME_ASSET")
                return false
            }
        }
        true
    }.onFailure { Log.w(TAG, "unpacking $RUNTIME_ASSET failed", it) }.getOrDefault(false)

    /** files/bin 里每个命令一条符号链接，指向安装库目录里对应的程序；已经指对的不动。 */
    private fun linkPrograms(context: Context, home: File) {
        val bin = EnginePaths.binDir(context).apply { mkdirs() }
        val nativeDir = context.applicationInfo.nativeLibraryDir
        var linked = 0
        for ((name, lib) in PROGRAMS) {
            val target = File(nativeDir, lib)
            if (!target.exists()) {
                Log.w(TAG, "$lib missing in nativeLibraryDir: $name will not work")
                continue
            }
            val link = File(bin, name)
            // 「读旧链接」单独判断：第一次安装时链接还不存在，readlink 会抛 ENOENT。
            // 和建链接放在同一个 runCatching 里的话，异常会跳到失败处理，链接一个都建不出来（1.5.9 在真机上踩到过）。
            val already = runCatching { Os.readlink(link.path) == target.path }.getOrDefault(false)
            if (already) continue
            runCatching {
                link.delete()
                Os.symlink(target.path, link.path)
                linked++
            }.onFailure { Log.w(TAG, "linking $name failed", it) }
        }
        Log.i(TAG, "GCC programs linked ($linked)")
    }

    /**
     * files/run/gcc-home 兼容旧入口（新入口优先读 files/gcc/current）。拒绝软链；原子替换，失败保留旧 marker。
     */
    internal fun writeHomeMarker(filesDir: File, home: File): Boolean {
        val marker = homeMarker(filesDir)
        val parent = marker.parentFile ?: return false
        if (ToolchainLinks.isSymlink(marker)) {
            Log.w(TAG, "$marker is a symlink; refusing to write through it")
            return false
        }
        if (ToolchainLinks.isSymlink(parent) || (parent.exists() && !parent.isDirectory)) {
            Log.w(TAG, "$parent is not a plain directory; refusing to write GCC marker")
            return false
        }
        if (!parent.exists() && !parent.mkdirs()) {
            Log.w(TAG, "cannot create $parent; cannot write GCC marker")
            return false
        }
        if (ToolchainLinks.isSymlink(parent) || !parent.isDirectory) return false
        val text = home.path + "\n"
        if (marker.isFile && marker.readText() == text) return true
        return runCatching {
            val tmp = File(parent, ".gcc-home.tmp-${UUID.randomUUID()}")
            try {
                tmp.writeText(text)
                try {
                    Files.move(
                        tmp.toPath(),
                        marker.toPath(),
                        StandardCopyOption.REPLACE_EXISTING,
                        StandardCopyOption.ATOMIC_MOVE,
                    )
                } catch (_: AtomicMoveNotSupportedException) {
                    Files.move(tmp.toPath(), marker.toPath(), StandardCopyOption.REPLACE_EXISTING)
                }
            } catch (error: Throwable) {
                runCatching { if (tmp.isFile && !ToolchainLinks.isSymlink(tmp)) tmp.delete() }
                throw error
            }
            true
        }.onFailure { Log.w(TAG, "writing ${marker.path} failed", it) }.getOrDefault(false)
    }
}
