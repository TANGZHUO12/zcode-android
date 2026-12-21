package com.tangzhuo.zcode.engine

import android.content.Context
import android.util.Log
import java.io.File
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * CMake 4.5 / CTest / Ninja 的资源安装器（1.7.6）。
 *
 * 可执行程序在安装库目录里（libzccmake.so、libzcctest.so、真 Ninja 的 libzcninja.so 与入口 wrapper 的
 * libzcninjawrap.so），由 EngineInstaller 在 files/bin 建稳定链接：
 *  - `files/bin/cmake`、`files/bin/ctest`；CMake 本体要求可执行目录以 `/bin` 结尾，并在同级 `share/cmake-4.5` 找到
 *    资源根，所以模型和 CMake 自调用都必须走这两个稳定入口，不能直接执行 nativeLibraryDir 里的真实文件。
 *  - `files/bin/ninja` 指向 wrapper，负责并行预算/透传；工具链和 cmake-tools.mjs 都用这个稳定入口。
 *
 * 数据来自 assets/cmake-runtime.zip（内容：share/cmake-4.5、share/zcode-cmake、doc/cmake-4.5 和许可），
 * EngineInstaller.installAssetZip 解到 files/cmake/<cmake-runtime.sha256 前 16 位>/，全部文件设只读，写 `.installed`。
 * 稳定视图在 files/share 下，用相对软链指向当前版本目录：
 *  - `files/share/cmake-4.5 -> ../cmake/<版本>/share/cmake-4.5`
 *  - `files/share/zcode-cmake -> ../cmake/<版本>/share/zcode-cmake`
 * 升级时先确认新版本安装完整（关键文件齐全）再原子替换两条软链，最后才清掉旧版本目录；安装/校验失败时旧链接和旧目录
 * 原样保留。files/run/cmake-home 记的是稳定视图 files/share/cmake-4.5（不是版本目录），和 files/run/gcc-home 并存。
 *
 * files/cmake 和 files/share 都在受保护名单里（engine/file-guard.cjs 的 APP_PROTECTED_ROOTS、PythonHost.kt 的 deny）。
 * 失败只记日志、不阻塞引擎启动（和 GCC / GDB 数据安装同一个约定）。
 */
object CmakeToolchain {
    private const val TAG = "CmakeToolchain"
    private const val ASSET = "cmake-runtime"
    private const val HOME_MARKER = "run/cmake-home"

    /** 稳定视图（files/share 下的名字）→ 版本目录里的实际目录。 */
    private val STABLE_LINKS = listOf(
        "cmake-4.5" to "share/cmake-4.5",
        "zcode-cmake" to "share/zcode-cmake",
    )

    /** 新版本必须齐全的关键条目；缺任何一个都不切换稳定链接。 */
    private val REQUIRED = listOf(
        "share/cmake-4.5/Modules/CMake.cmake",
        "share/cmake-4.5/Templates",
        "share/zcode-cmake/zcode-toolchain.cmake",
        "share/zcode-cmake/Platform/ZCode.cmake",
        "share/zcode-cmake/ZCodeHelpers.cmake",
        "share/zcode-cmake/android-prefix/include/android/api-level.h",
        "doc/cmake-4.5/LICENSE.rst",
    )

    private fun isVersion(value: String): Boolean = value.length == 16 && value.all { it in "0123456789abcdef" }

    /** assets/cmake-runtime.sha256 的前 16 位；和 EngineInstaller.installAssetZip 认的目录名是同一个算法。 */
    fun versionDir(sha256Text: String): String = sha256Text.trim().take(16)

    fun root(context: Context): File = File(context.filesDir, "cmake")

    fun share(context: Context): File = File(context.filesDir, "share")

    /** 安装包里带没带 CMake（以 libzccmake.so 在不在为准）。 */
    fun shipped(context: Context): Boolean = File(context.applicationInfo.nativeLibraryDir, "libzccmake.so").exists()

    /** 当前版本的 CMake 资源根目录（files/cmake/<版本>/）；没解过返回 null。 */
    fun installedDir(context: Context): File? {
        val version = assetVersion(context) ?: return null
        return File(root(context), version).takeIf { File(it, ".installed").isFile }
    }

    private fun assetVersion(context: Context): String? = runCatching {
        val text = context.assets.open("$ASSET.sha256").bufferedReader().use { it.readLine() ?: "" }
        versionDir(text)
    }.getOrNull()?.takeIf(::isVersion)

    /** files/run/cmake-home 的内容：稳定视图 files/share/cmake-4.5（不是版本目录）。 */
    fun homeMarkerText(filesDir: File): String = File(filesDir, "share/cmake-4.5").path + "\n"

    fun homeMarker(context: Context): File = File(context.filesDir, HOME_MARKER)

    /** 某条稳定链接在 files/share 下的相对目标；名字不认识返回 null。 */
    fun stableLinkTarget(version: String, name: String): String? {
        val actual = STABLE_LINKS.toMap()[name] ?: return null
        return "../cmake/$version/$actual"
    }

    /** 所有稳定链接（链接文件 → 相对目标）；给测试和审查用。 */
    fun stableLinks(filesDir: File, version: String): Map<File, String> =
        STABLE_LINKS.associate { (name, actual) -> File(File(filesDir, "share"), name) to "../cmake/$version/$actual" }

    /** 一个版本目录是否装完整：关键文件/目录在、没有软链。返回问题列表（空就是完整）。 */
    fun layoutProblems(dir: File): List<String> {
        val problems = mutableListOf<String>()
        if (!dir.isDirectory) return listOf("目录不存在：$dir")
        if (ToolchainLinks.isSymlink(dir)) return listOf("目录是符号链接：$dir")
        for (relative in REQUIRED) {
            val entry = File(dir, relative)
            val expectedDir = relative == "share/cmake-4.5/Templates"
            if (!entry.exists() || ToolchainLinks.isSymlink(entry)) {
                problems += "缺少 $relative"
            } else if (expectedDir && !entry.isDirectory) {
                problems += "$relative 不是目录"
            } else if (!expectedDir && !entry.isFile) {
                problems += "$relative 不是文件"
            }
        }
        return problems
    }

    /** 当前稳定链是否还指着这个版本（例如同一版本重复校验失败时不能把正在用的目录删了）。 */
    private fun linksPointToVersion(filesDir: File, version: String): Boolean {
        for ((link, _) in stableLinks(filesDir, version)) {
            if (ToolchainLinks.isSymlink(link) && ToolchainLinks.linkTarget(link)?.startsWith("../cmake/$version/") == true) {
                return true
            }
        }
        return false
    }

    /**
     * 新版本安装/校验/只读化失败时清掉半成品，保证下次启动会重新解压（installAssetZip 看 .installed；
     * 不删它的话以后每次启动都跳过解压）。
     * 旧稳定链接仍指向当前版本时只删除 .installed 标记，目录和链接保持原样；否则整棵新版本目录安全删除
     * （不跟随软链）。
     */
    private fun discardInvalidVersion(filesDir: File, dir: File, version: String) {
        if (ToolchainLinks.isSymlink(dir)) {
            runCatching { dir.delete() }
            return
        }
        if (linksPointToVersion(filesDir, version)) {
            val marker = File(dir, ".installed")
            if (marker.isFile && !ToolchainLinks.isSymlink(marker)) runCatching { marker.delete() }
            Log.w(TAG, "kept runtime $version because a stable link still points at it; removed .installed for retry")
            return
        }
        if (!ToolchainLinks.deleteTree(dir)) Log.w(TAG, "cannot remove incomplete CMake runtime ${dir.path}")
    }

    /**
     * 测试和安装共用的核心：用一个已经解好的版本目录切稳定视图。
     * [provide] 负责把新版本解出来（正常是 EngineInstaller.installAssetZip）；抛错/不完整都保留旧链接和旧目录，
     * 并删掉不合格的新版本半成品好让下次重试。[replaceLink] 可注入用于测试第二条链接失败的回滚。
     */
    internal fun prepareRuntime(
        filesDir: File,
        version: String,
        provide: () -> File,
    ): File? = prepareRuntime(filesDir, version, provide) { link, target -> ToolchainLinks.replace(link, target) }

    internal fun prepareRuntime(
        filesDir: File,
        version: String,
        provide: () -> File,
        replaceLink: (File, String) -> Boolean,
    ): File? {
        if (!isVersion(version)) {
            Log.w(TAG, "invalid CMake runtime version '$version'")
            return null
        }
        val root = File(filesDir, "cmake")
        val share = File(filesDir, "share")
        if (ToolchainLinks.isSymlink(root) || (root.exists() && !root.isDirectory)) {
            Log.w(TAG, "$root is not a plain directory; refusing to install CMake runtime")
            return null
        }
        if (ToolchainLinks.isSymlink(share) || (share.exists() && !share.isDirectory)) {
            Log.w(TAG, "$share is not a plain directory; refusing to switch CMake stable links")
            return null
        }
        val dir = try {
            provide()
        } catch (error: Throwable) {
            Log.w(TAG, "installing CMake runtime $version failed", error)
            return null
        }
        if (dir.name != version) {
            Log.w(TAG, "CMake runtime unpacked to ${dir.name}, expected $version; keeping the previous stable links")
            return null
        }
        if (ToolchainLinks.isSymlink(dir)) {
            Log.w(TAG, "CMake runtime directory is a symlink; refusing to use it")
            discardInvalidVersion(filesDir, dir, version)
            return null
        }
        val problems = layoutProblems(dir)
        if (problems.isNotEmpty()) {
            Log.w(TAG, "CMake runtime $version is incomplete: ${problems.joinToString("; ")}; keeping the previous stable links")
            discardInvalidVersion(filesDir, dir, version)
            return null
        }
        // 已有的稳定链接如果被换成普通文件/目录，不覆盖也不删它（受保护目录之外也可能发生），直接失败。
        val links = stableLinks(filesDir, version)
        for (link in links.keys) {
            if (!ToolchainLinks.isSymlink(link) && link.exists()) {
                Log.w(TAG, "$link exists and is not a symlink; refusing to replace it")
                return null
            }
        }
        val readOnly = try {
            ToolchainLinks.makeFilesReadOnly(dir, setOf(".installed"))
        } catch (error: Throwable) {
            Log.w(TAG, "CMake runtime $version contains a symlink or unsafe entry: ${error.message}; keeping the previous stable links")
            discardInvalidVersion(filesDir, dir, version)
            return null
        }
        // 记录切换前的软链目标：第二条失败时把第一条回滚到原状态（原来没有链接就删掉新建的链接）。
        val previousTargets = links.keys.associateWith { link ->
            if (ToolchainLinks.isSymlink(link)) ToolchainLinks.linkTarget(link) else null
        }
        val switched = mutableListOf<File>()
        for ((link, target) in links) {
            if (!replaceLink(link, target)) {
                Log.w(TAG, "switching CMake stable link $link -> $target failed; rolling back")
                for (done in switched.asReversed()) {
                    val oldTarget = previousTargets[done]
                    if (oldTarget != null) {
                        if (!ToolchainLinks.replace(done, oldTarget)) {
                            Log.w(TAG, "rolling back CMake stable link $done -> $oldTarget failed")
                        }
                    } else if (ToolchainLinks.isSymlink(done)) {
                        runCatching { done.delete() }
                    }
                }
                return null
            }
            switched += link
        }
        writeHomeMarker(filesDir)
        val removed = cleanupOldVersions(root, version)
        Log.i(TAG, "CMake runtime ready at ${dir.name} ($readOnly files made read-only, removed $removed old versions)")
        return dir
    }

    /** 写 files/run/cmake-home（内容没变就不动；拒绝跟随软链）。 */
    internal fun writeHomeMarker(filesDir: File): Boolean {
        val marker = File(filesDir, HOME_MARKER)
        val text = homeMarkerText(filesDir)
        if (ToolchainLinks.isSymlink(marker)) {
            Log.w(TAG, "$marker is a symlink; refusing to write through it")
            return false
        }
        if (marker.isFile && marker.readText() == text) return true
        return runCatching {
            marker.parentFile?.mkdirs()
            val tmp = File(marker.parentFile, ".cmake-home.tmp-${java.util.UUID.randomUUID()}")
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
        }.onFailure { Log.w(TAG, "writing $marker failed", it) }.getOrDefault(false)
    }

    /** 清掉旧版本目录；不碰 [keep]、任何软链只删链接本身（绝不跟随）。返回删除的条目数。 */
    internal fun cleanupOldVersions(root: File, keep: String): Int {
        if (!root.isDirectory || ToolchainLinks.isSymlink(root)) return 0
        var removed = 0
        for (entry in root.listFiles().orEmpty()) {
            if (entry.name == keep) continue
            if (ToolchainLinks.deleteTree(entry)) removed++
        }
        return removed
    }

    /**
     * 引擎启动时调用：安装包里有 CMake 时把 cmake-runtime 解到 files/cmake/<版本>，
     * 设只读并切换稳定视图。安装包里没有 libzccmake.so 时什么都不做；失败只记日志。
     */
    fun install(context: Context): File? {
        if (!shipped(context)) return null
        val version = assetVersion(context) ?: run {
            Log.w(TAG, "assets/$ASSET.sha256 is missing or too short; CMake runtime is not installed")
            return null
        }
        val root = root(context).apply { mkdirs() }
        return prepareRuntime(context.filesDir, version) {
            EngineInstaller.installAssetZip(context, ASSET, root, "CMake runtime", deleteOld = false)
        }
    }
}
