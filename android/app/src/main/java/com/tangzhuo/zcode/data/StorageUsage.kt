package com.tangzhuo.zcode.data

import android.system.Os
import android.system.OsConstants
import java.io.File
import java.io.IOException
import java.nio.file.DirectoryIteratorException
import java.nio.file.Files
import java.nio.file.InvalidPathException
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.PosixFilePermission
import java.nio.file.attribute.PosixFileAttributeView

/**
 * 项目依赖占了多少、怎么清（用户 2026-12-07 要求：手机空间会被跑任务撑爆，得能看见、能清）。
 *
 * 放在「设置 → 归档管理」里，和归档/删除一起（用户 2026-12-07 定：不做单独的存储页）。
 * 三类东西的语义要分清：
 *  - **会话记录、项目文件**：不能清，清了对话或代码就没了；
 *  - **依赖**（`node_modules` 这类）：可以清，清了之后那个项目下次要重新装。这是**项目级**的
 *    （一个项目里几个会话共用一个工作区），所以不自动清，由用户在这里看着大小自己点；
 *  - 归档一个会话不动任何人的文件；删除一个会话只删它自己的记录和它自己的产物（上游的行为，
 *    同项目里别的会话、项目本身的文件都不碰）。
 *
 * P0-4 安全口径（1.7.8）：
 *  - 扫描 / 统计 / 软链判断一律走 lstat（NOFOLLOW）——每个被检查路径每次扫描/统计只 lstat 一次，失败关闭（不展开、不计入、不跟随）；
 *  - 删除统一走共享迭代 NOFOLLOW 原语 [deleteTreeNoFollow]，软链只 unlink 链接本身，绝不跟随、绝不 chmod 目标；
 *  - 外层保留各自的清理范围策略（依赖根删除、最外层软链保留、`ProjectCaches` 桶与 `project` 标记保留），并保留 `failed`
 *    供界面提示「部分未清理」，绝不把部分失败显示成「没有可清理的东西」；
 *  - 不自动清用户数据，也不改动其它 `deleteRecursively` 调用点。
 */
object WorkspaceDependencies {
    /** 认作「依赖」的目录名：出现在工作区里就是能重装的。 */
    val NAMES = listOf("node_modules", ".pnpm-store", ".venv", "Pods", ".cxx")

    /**
     * 这个相对路径是不是依赖目录（或者它下面的东西）。按**路径段**判断，不看子串：
     * `docs/node_modules.md` 是个文件，不算；`packages/app/node_modules/x` 算。
     */
    fun isDependency(relative: String): Boolean {
        val path = relative.trim('/')
        if (path.isEmpty()) return false
        return path.split('/').any { it in NAMES }
    }

    /**
     * 扫描工作区找依赖根：每个目录项只 lstat 一次（`lstatNoFollow`），软链一律跳过不进入。
     * 返回 `dirs to scanFailed`：`scanFailed` 表示扫描途中某项 lstat / 列目录失败（失败关闭：不进该项，同时保留失败标记供外层 UI 使用）。
     */
    private fun scanDependencyDirs(rootPath: Path): Pair<List<File>, Boolean> {
        val rootAttrs = lstatOrNull(rootPath) ?: return emptyList<File>() to false // 不存在或读不到根：由外层根策略处理，不当部分删除失败
        if (rootAttrs.isSymbolicLink || !rootAttrs.isDirectory) return emptyList<File>() to false

        val found = ArrayList<File>()
        var scanFailed = false
        val stack = ArrayDeque<Path>()
        stack.addLast(rootPath)
        var visited = 0
        while (stack.isNotEmpty() && visited < MAX_DIRS) {
            val dir = stack.removeLast()
            visited++
            val children = try {
                Files.newDirectoryStream(dir).use { stream -> stream.map { it }.toList() }
            } catch (_: IOException) {
                scanFailed = true
                continue
            } catch (_: SecurityException) {
                scanFailed = true
                continue
            } catch (_: DirectoryIteratorException) {
                scanFailed = true
                continue
            } catch (_: IllegalArgumentException) {
                scanFailed = true
                continue
            }
            for (child in children) {
                // 每项恰好 lstat 一次；失败关闭（不展开、不加入依赖根）。
                val attrs = lstatOrNull(child) ?: run {
                    scanFailed = true
                    continue
                }
                if (attrs.isSymbolicLink || !attrs.isDirectory) continue
                val name = child.fileName?.toString().orEmpty()
                if (name in NAMES) found.add(child.toFile()) else stack.addLast(child)
            }
        }
        return found to scanFailed
    }

    /**
     * 工作区里的依赖有多大。只看依赖根目录（最外层软链依赖根保留不算），内部不跟符号链接：
     * 经修正的 `directorySize` 对目录项每次只 lstat 一次，软链与读不到的项目都不计入。
     */
    fun size(workspace: File): Pair<Long, Int> {
        val rootPath = runCatching { workspace.toPath().toAbsolutePath().normalize() }.getOrNull() ?: return 0L to 0
        if (rootPath.parent == null || workspace.path.isBlank()) return 0L to 0
        val (dirs, _) = scanDependencyDirs(rootPath)
        var bytes = 0L
        var files = 0
        for (dir in dirs) {
            val (b, f) = directorySize(dir)
            bytes += b
            files += f
        }
        return bytes to files
    }

    /** 清掉一个工作区的依赖，返回实际删掉的普通文件逻辑字节。只清依赖根，最外层软链保留不删。 */
    fun clean(workspace: File): Long = cleanReport(workspace).freedBytes

    /** 与 [clean] 同一实现，但把 `failed` 一并保留给界面判断「部分未清理」。 */
    fun cleanReport(workspace: File): StorageCleanResult = cleanReportWithHook(workspace, { false }, {})

    internal fun cleanWithHook(workspace: File, failOn: (Path) -> Boolean): Long =
        cleanReportWithHook(workspace, failOn, {}).freedBytes

    /** 完整外层实现：[failOn] 与 [beforeDirChmod] 只供 JVM 单测做受控失败 / 换链注入（生产恒默认）。 */
    internal fun cleanReportWithHook(
        workspace: File,
        failOn: (Path) -> Boolean,
        beforeDirChmod: (Path) -> Unit = {},
    ): StorageCleanResult {
        val rootPath = runCatching { workspace.toPath().toAbsolutePath().normalize() }.getOrNull()
            ?: return StorageCleanResult(0L, failed = true)
        // root="/"（含 /tmp/.. 这类归一化后是文件系统根的路径）在任何遍历/删除之前就拒绝。
        if (workspace.path.isBlank() || rootPath.parent == null) return StorageCleanResult(0L, failed = true)
        val rootAttrs = lstatOrNull(rootPath) ?: return StorageCleanResult(0L, failed = false)
        if (rootAttrs.isSymbolicLink || !rootAttrs.isDirectory) return StorageCleanResult(0L, failed = false) // 最外层软链工作区保留策略

        val (dirs, scanFailed) = scanDependencyDirs(rootPath)
        var freed = 0L
        var failed = scanFailed
        for (dir in dirs) {
            if (dir.name !in NAMES) continue
            // 外层边界核对：必须在 workspace 之下，且路径段都是真实目录（不跟软链绕出去）。
            if (!isRealSubdirectoryOf(rootPath, dir.toPath())) {
                failed = true
                continue
            }
            // 进共享原语前再确认一次依赖根本身仍不是软链（最外层软链保留）；只 lstat 一次。
            val before = lstatOrNull(dir.toPath())
            if (before == null) {
                failed = true
                continue
            }
            if (before.isSymbolicLink || !before.isDirectory) continue // 外层软链依赖根按策略保留，不算部分失败
            val result = deleteTreeNoFollowWithChmodHook(dir, failOn = failOn, beforeDirChmod = beforeDirChmod)
            freed += result.freedBytes
            if (result.failed) failed = true
        }
        return StorageCleanResult(freed, failed)
    }

    /** 找依赖目录时最多看这么多层目录，防止有人把整个存储当工作区。 */
    private const val MAX_DIRS = 20_000
}

/** 外层清理结果：`freedBytes` 只含本次实际成功删除的普通文件字节，`failed` 表示有扫描/换链/删除失败，供 UI 提示「部分未清理」。 */
data class StorageCleanResult(val freedBytes: Long, val failed: Boolean)

/** 给人看的大小：1.2 GB、312 MB、48 KB。 */
fun formatBytes(bytes: Long): String {
    if (bytes < 1024) return "$bytes B"
    val units = listOf("KB", "MB", "GB", "TB")
    var value = bytes.toDouble() / 1024
    var unit = 0
    while (value >= 1024 && unit < units.lastIndex) {
        value /= 1024
        unit++
    }
    val text = if (value >= 100) "%.0f".format(value) else if (value >= 10) "%.1f".format(value) else "%.2f".format(value)
    return "$text ${units[unit]}"
}

/**
 * 目录有多大：迭代累加普通文件逻辑大小，不跟符号链接。
 *  - 根 [dir] 是软链 → `0 to 0`（不跟入目标统计）；
 *  - 根 [dir] 是普通文件 → `attrs.size() to 1`（修原型只对目录统计导致顶层普通文件大小/文件数算成 0 的漏洞）；
 *  - 每个路径项（含根和每个子项）恰好 lstat 一次（`lstatNoFollow`），lstat 失败一律失败关闭（不展开、不计入）；
 *    软链项不计入也不进入；特殊文件不计普通文件字节。
 */
fun directorySize(dir: File): Pair<Long, Int> {
    val rootPath = runCatching { dir.toPath() }.getOrNull() ?: return 0L to 0
    val rootAttrs = lstatOrNull(rootPath) ?: return 0L to 0
    if (rootAttrs.isSymbolicLink) return 0L to 0
    if (rootAttrs.isRegularFile) return rootAttrs.size() to 1
    if (!rootAttrs.isDirectory) return 0L to 0

    var bytes = 0L
    var files = 0
    val stack = ArrayDeque<Path>()
    stack.addLast(rootPath)
    while (stack.isNotEmpty()) {
        val current = stack.removeLast()
        val children = try {
            Files.newDirectoryStream(current).use { stream -> stream.map { it }.toList() }
        } catch (_: Exception) {
            // IOException / SecurityException / DirectoryIteratorException / IllegalArgumentException：失败关闭，不继续按未确认项展开。
            continue
        }
        for (child in children) {
            val attrs = lstatOrNull(child) ?: continue // 每项只 lstat 一次，失败关闭
            if (attrs.isSymbolicLink) continue
            if (attrs.isDirectory) {
                stack.addLast(child)
            } else if (attrs.isRegularFile) {
                bytes += attrs.size()
                files++
            }
        }
    }
    return bytes to files
}

/**
 * 是不是符号链接：显式 lstat（NOFOLLOW）语义，不靠 canonicalPath 启发式，也不把 lstat 异常吞成 false。
 * **失败关闭**：NUL 非法路径（InvalidPathException）、ENAMETOOLONG 等 IOException、SecurityException、目标已消失一律返回 true，
 * 调用方因此不会把它当普通目录去展开。业务外层若需要区分「软链」与「不存在」，请直接用内部的 `lstatOrNull`。
 */
fun isSymlink(file: File): Boolean {
    val path = try {
        file.toPath()
    } catch (_: InvalidPathException) {
        return true
    } catch (_: IllegalArgumentException) {
        return true
    } catch (_: SecurityException) {
        return true
    }
    return try {
        lstatNoFollow(path).isSymbolicLink
    } catch (_: IOException) {
        true
    } catch (_: SecurityException) {
        true
    } catch (_: IllegalArgumentException) {
        true
    }
}

/** 统一的 NOFOLLOW lstat（不跟随软链）；所有内部 lstat 调用都走这里。 */
internal fun lstatNoFollow(path: Path): BasicFileAttributes =
    Files.readAttributes(path, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)

/** 非抛出版 lstat：任何 IO / Security / InvalidPath 异常都返回 null（失败关闭），调用方绝不拿它当「普通文件/目录」处理。 */
internal fun lstatOrNull(path: Path): BasicFileAttributes? = try {
    lstatNoFollow(path)
} catch (_: IOException) {
    null
} catch (_: SecurityException) {
    null
} catch (_: IllegalArgumentException) {
    null
}

/** 共享迭代式 NOFOLLOW 删除结果：`freedBytes` 只累计本次实际 unlink 成功的普通文件逻辑字节（lstat.size()）。 */
class NoFollowDeleteResult internal constructor(
    val freedBytes: Long,
    val deletedFiles: Int,
    val failed: Boolean,
)

private class NoFollowFrame(
    val path: Path,
    val exiting: Boolean,
    val fileKey: Any? = null,
    val parentPath: Path? = null,
    val parentKey: Any? = null,
)

private enum class RemoveOutcome { REMOVED, GONE, FAILED }

/** fileKey 身份比较：两侧都必须非 null 且相等；fileKey == null 一律 false（失败关闭，绝不把 null == null 当「同一 inode」放行）。 */
internal fun sameNonNullFileKey(actual: Any?, expected: Any?): Boolean =
    actual != null && expected != null && actual == expected

/** 真实目录身份判断：类型为真实目录，且 fileKey 两侧非 null 且匹配。 */
internal fun isRealDir(attrs: BasicFileAttributes, expectedFileKey: Any?): Boolean =
    !attrs.isSymbolicLink && attrs.isDirectory && sameNonNullFileKey(attrs.fileKey(), expectedFileKey)

/**
 * 直接父目录复核（NOFOLLOW lstat 一次 + fileKey 非空匹配）。
 * [parentPath] 为 null 表示根本身（由外层根校验把关）；非 null 时 [expectedFileKey] 不能为 null，且当前 lstat 的 fileKey 必须非 null 且一致。
 * 失败一律返回 false 不外抛（调用方显式记 `failed`），绝不把父目录消失当成「目标已正常消失」。
 */
internal fun parentStillMatches(parentPath: Path?, expectedFileKey: Any?): Boolean {
    if (parentPath == null) return true
    if (expectedFileKey == null) return false
    val attrs = lstatOrNull(parentPath) ?: return false
    return isRealDir(attrs, expectedFileKey)
}

private fun parentUnchanged(frame: NoFollowFrame): Boolean =
    parentStillMatches(frame.parentPath, frame.parentKey)

private val isAndroidRuntime: Boolean by lazy {
    val vm = System.getProperty("java.vm.name").orEmpty()
    val runtime = System.getProperty("java.runtime.name").orEmpty()
    vm.contains("dalvik", ignoreCase = true) || runtime.contains("android", ignoreCase = true)
}

/** Linux/Android ABI 通用 O_DIRECTORY 值：asm-generic/fcntl.h `00200000`（八进制）= 0x10000（NDK 27 头文件核对；公开 SDK OsConstants 未导出该常量）。 */
private const val LINUX_O_DIRECTORY = 0x10000

/**
 * 真实目录展开前确保 owner rwx（Go module 缓存等 0555 目录缺 x 连子项都读不了）。
 * Android 上用 `Os.open(O_RDONLY|O_NOFOLLOW|O_DIRECTORY)` 打开目录本身，再 `Os.fstat(fd)` 确认是目录、按需 `Os.fchmod(fd)` 补权限：
 * 全程只操作已打开的 fd，不跟随软链，也不调用 `File.setReadable/Writable/Executable`（那些按路径走、会跟随软链改到目标）。
 * 软链或打开/fstat/fchmod 失败一律返回 false（失败关闭）；普通文件不在这里改权限（unlink 只看父目录写权限）。
 */
internal fun ensureDirOwnerRwx(dir: Path): Boolean {
    if (isAndroidRuntime) {
        var fd: java.io.FileDescriptor? = null
        return try {
            fd = Os.open(dir.toString(), OsConstants.O_RDONLY or OsConstants.O_NOFOLLOW or LINUX_O_DIRECTORY, 0)
            val st = Os.fstat(fd)
            if (!OsConstants.S_ISDIR(st.st_mode)) {
                false
            } else {
                val desired = st.st_mode or OsConstants.S_IRWXU
                if (st.st_mode != desired) Os.fchmod(fd, desired)
                true
            }
        } catch (_: Exception) {
            false
        } finally {
            if (fd != null) runCatching { Os.close(fd) }
        }
    }

    // 桌面 JVM 单测回退（仅非 Android 运行时走到）：NOFOLLOW lstat 确认真实目录后，用 NOFOLLOW Posix 属性接口改权限；
    // 若路径已是软链，lstat 检查拒绝，setAttribute(NOFOLLOW_LINKS) 在软链上也不会跟随（macOS 实测抛 FileSystemException）。
    val before = lstatOrNull(dir) ?: return false
    if (before.isSymbolicLink || !before.isDirectory || before.fileKey() == null) return false
    return try {
        val view = Files.getFileAttributeView(dir, PosixFileAttributeView::class.java, LinkOption.NOFOLLOW_LINKS) ?: return false
        val current = view.readAttributes().permissions()
        val perms = HashSet(current)
        perms.add(PosixFilePermission.OWNER_READ)
        perms.add(PosixFilePermission.OWNER_WRITE)
        perms.add(PosixFilePermission.OWNER_EXECUTE)
        if (perms != current) {
            Files.setAttribute(dir, "posix:permissions", perms, LinkOption.NOFOLLOW_LINKS)
        }
        val after = lstatOrNull(dir) ?: return false
        isRealDir(after, before.fileKey())
    } catch (_: Exception) {
        false
    }
}

/**
 * 最终删除：再次 NOFOLLOW lstat 复核类型/软链/fileKey（fileKey 两侧非 null 且一致），全部一致才 `Files.delete`。
 * `Files.delete` 对非目录走 unlink(2)、目录走 rmdir(2)；复核与调用之间即使再换链，最后一级软链也只 unlink 链接本身。
 */
private fun removePath(
    path: Path,
    expectDir: Boolean,
    expectSymlink: Boolean,
    expectedFileKey: Any?,
    failOn: (Path) -> Boolean,
): RemoveOutcome {
    val now = try {
        lstatNoFollow(path)
    } catch (_: NoSuchFileException) {
        return RemoveOutcome.GONE
    } catch (_: IOException) {
        return RemoveOutcome.FAILED
    } catch (_: SecurityException) {
        return RemoveOutcome.FAILED
    } catch (_: IllegalArgumentException) {
        return RemoveOutcome.FAILED
    }
    if (now.isSymbolicLink != expectSymlink) return RemoveOutcome.FAILED
    if (expectDir != now.isDirectory) return RemoveOutcome.FAILED
    if (!sameNonNullFileKey(now.fileKey(), expectedFileKey)) return RemoveOutcome.FAILED
    if (failOn(path)) return RemoveOutcome.FAILED
    return try {
        Files.delete(path)
        RemoveOutcome.REMOVED
    } catch (_: NoSuchFileException) {
        RemoveOutcome.GONE
    } catch (_: IOException) {
        RemoveOutcome.FAILED
    } catch (_: SecurityException) {
        RemoveOutcome.FAILED
    } catch (_: IllegalArgumentException) {
        RemoveOutcome.FAILED
    }
}

/**
 * 共享迭代式 NOFOLLOW 删除原语（WorkspaceDependencies 与 ProjectCaches 共用）：
 * - 每项展开时 lstat 一次判类型：软链只 unlink 链接本身（不计 freed、不 chmod、绝不展开），普通文件只删自身并按 lstat.size() 计真实释放字节，
 *   只有真实目录才展开，且目录要求非 null `fileKey` 以钉住 inode 身份（fileKey=null 失败关闭）；
 * - 显式 `ArrayDeque` 后序遍历不递归；`newDirectoryStream` 用 `use` 立即物化子路径并关闭流，不跨层持有文件描述符；
 * - 子项删除/目录 rmdir 前用 `parentStillMatches` 复核父目录仍是当初那个 inode（fileKey 匹配）；
 * - 底层不认识业务文件名：`project` 标记保留完全由外层 `ProjectCaches` 循环做；
 * - [failOn] 与 [beforeDirChmod] 仅供 JVM 单测做受控失败 / 换链注入（生产路径恒默认空实现）。
 *
 * 已知边界：`Files.delete` 是路径式系统调用，同 UID 活跃攻击者在「最后 lstat → unlink」间隙持续换链仍有理论 TOCTOU 窗口；
 * 不依赖桌面 SecureDirectoryStream 假设，不承诺完全消除同 UID 持续换链，但软链本身永远只 unlink 链接、绝不进目标。
 */
internal fun deleteTreeNoFollow(
    target: File,
    failOn: (Path) -> Boolean = { false },
): NoFollowDeleteResult = deleteTreeImpl(target, failOn, {})

/** 与 [deleteTreeNoFollow] 同一实现，额外带单测专用的 chmod 前换链注入点；调用方用命名参数避免两个函数型参数混绑。 */
internal fun deleteTreeNoFollowWithChmodHook(
    target: File,
    failOn: (Path) -> Boolean = { false },
    beforeDirChmod: (Path) -> Unit = {},
): NoFollowDeleteResult = deleteTreeImpl(target, failOn, beforeDirChmod)

private fun deleteTreeImpl(
    target: File,
    failOn: (Path) -> Boolean,
    beforeDirChmod: (Path) -> Unit,
): NoFollowDeleteResult {
    val rootPath = runCatching { target.toPath().toAbsolutePath().normalize() }.getOrNull()
        ?: return NoFollowDeleteResult(0L, 0, failed = true)
    if (rootPath.parent == null) return NoFollowDeleteResult(0L, 0, failed = true)

    var freedBytes = 0L
    var deletedFiles = 0
    var failed = false
    val stack = ArrayDeque<NoFollowFrame>()
    stack.addLast(NoFollowFrame(rootPath, exiting = false))

    while (stack.isNotEmpty()) {
        val frame = stack.removeLast()
        val path = frame.path
        try {
            if (frame.exiting) {
                if (!parentUnchanged(frame)) {
                    failed = true
                    continue
                }
                when (removePath(path, expectDir = true, expectSymlink = false, expectedFileKey = frame.fileKey, failOn = failOn)) {
                    RemoveOutcome.REMOVED, RemoveOutcome.GONE -> Unit
                    RemoveOutcome.FAILED -> failed = true
                }
                continue
            }

            if (!parentUnchanged(frame)) {
                failed = true
                continue
            }
            val attrs = lstatNoFollow(path)

            if (attrs.isSymbolicLink) {
                when (removePath(path, expectDir = false, expectSymlink = true, expectedFileKey = attrs.fileKey(), failOn = failOn)) {
                    RemoveOutcome.REMOVED, RemoveOutcome.GONE -> Unit
                    RemoveOutcome.FAILED -> failed = true
                }
                continue
            }

            if (!attrs.isDirectory) {
                val regular = attrs.isRegularFile
                val logicalSize = if (regular) attrs.size() else 0L
                when (removePath(path, expectDir = false, expectSymlink = false, expectedFileKey = attrs.fileKey(), failOn = failOn)) {
                    RemoveOutcome.REMOVED -> if (regular) {
                        freedBytes += logicalSize
                        deletedFiles++
                    }
                    RemoveOutcome.GONE -> Unit
                    RemoveOutcome.FAILED -> failed = true
                }
                continue
            }

            // 真实目录：fileKey 必须非 null 才能钉住后续 inode 身份（fileKey == null 失败关闭，不展开、不删子项）。
            if (attrs.fileKey() == null) {
                failed = true
                continue
            }
            // 单测受控换链注入点：模拟 chmod 前把目录换成软链；随后 ensureDirOwnerRwx 的 O_NOFOLLOW / lstat 必须拒绝且不碰哨兵目标。
            try {
                beforeDirChmod(path)
            } catch (_: Exception) {
                failed = true
                continue
            }
            if (!ensureDirOwnerRwx(path)) {
                failed = true
                continue
            }
            val openedAttrs = lstatOrNull(path)
            if (openedAttrs == null || !isRealDir(openedAttrs, attrs.fileKey())) {
                failed = true
                continue
            }
            val children: List<Path> = try {
                Files.newDirectoryStream(path).use { stream -> stream.map { it }.toList() }
            } catch (_: Exception) {
                failed = true
                continue
            }
            val listedAttrs = lstatOrNull(path)
            if (listedAttrs == null || !isRealDir(listedAttrs, attrs.fileKey())) {
                // 列出子项前后目录 inode/类型变了：丢弃这批按路径拼出的子项，绝不进去删。
                failed = true
                continue
            }
            stack.addLast(
                NoFollowFrame(
                    path,
                    exiting = true,
                    fileKey = listedAttrs.fileKey(),
                    parentPath = frame.parentPath,
                    parentKey = frame.parentKey,
                )
            )
            for (i in children.indices.reversed()) {
                stack.addLast(NoFollowFrame(children[i], exiting = false, parentPath = path, parentKey = listedAttrs.fileKey()))
            }
        } catch (_: NoSuchFileException) {
            // 当前项 path 自己在 lstat 时已消失：不记失败也不计 freed（父目录消失由 parentUnchanged 显式记 failed=true）。
        } catch (_: DirectoryIteratorException) {
            failed = true
        } catch (_: IOException) {
            failed = true
        } catch (_: SecurityException) {
            failed = true
        } catch (_: IllegalArgumentException) {
            failed = true
        }
    }
    return NoFollowDeleteResult(freedBytes, deletedFiles, failed)
}

/**
 * 按路径段校验 [candidate] 严格位于 [root] 之下（不是根本身、无 `..` 段），且从 [root] 到 [candidate]
 * 的每一段都经 lstat（NOFOLLOW）确认是真实目录（不含软链）。不从 `/` 往上数祖先，避免 macOS `/var` 顶层链接误伤。
 */
private fun isRealSubdirectoryOf(root: Path, candidate: Path): Boolean {
    val normalizedRoot = root.toAbsolutePath().normalize()
    val normalizedCandidate = candidate.toAbsolutePath().normalize()
    if (normalizedRoot.parent == null) return false
    if (normalizedCandidate == normalizedRoot) return false
    if (!normalizedCandidate.startsWith(normalizedRoot)) return false
    val relative = normalizedRoot.relativize(normalizedCandidate)
    if (relative.nameCount == 0) return false
    for (segment in relative) {
        val name = segment.toString()
        if (name.isEmpty() || name == "." || name == "..") return false
    }
    val rootAttrs = lstatOrNull(normalizedRoot) ?: return false
    if (rootAttrs.isSymbolicLink || !rootAttrs.isDirectory) return false
    var current = normalizedRoot
    for (segment in relative) {
        current = current.resolve(segment)
        val segAttrs = lstatOrNull(current) ?: return false
        if (segAttrs.isSymbolicLink || !segAttrs.isDirectory) return false
    }
    return true
}
