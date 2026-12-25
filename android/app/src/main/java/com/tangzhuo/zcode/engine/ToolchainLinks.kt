package com.tangzhuo.zcode.engine

import java.io.File
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.Paths
import java.nio.file.StandardCopyOption
import java.nio.file.attribute.BasicFileAttributes
import java.util.UUID

/**
 * 工具链稳定视图用的受控软链 / 只读 / 清理小工具（1.7.6）。
 *
 * 两个稳定视图（`files/gcc/current`、`files/share/cmake-4.5`、`files/share/zcode-cmake`）都要在升级时原子切换：
 * 先建临时软链，再 rename 覆盖目标软链；**只替换软链或空位，不覆盖普通文件/目录**，也不跟随软链去删目标。
 * 临时软链使用唯一随机名，绝不删除已有普通文件。
 * 旧版本目录清理同理：遇到软链只删链接本身，绝不进入它指向的目录（防止误删 current 或外部文件）。
 * 只读化前先递归检查整棵树没有软链，再逐个 setReadOnly，避免经目录软链改到外部文件。
 * 用 java.nio.file 在 JVM 单测和 Android 上行为一致。
 */
internal object ToolchainLinks {
    fun isSymlink(file: File): Boolean = runCatching { Files.isSymbolicLink(file.toPath()) }.getOrDefault(false)

    /** NOFOLLOW 普通文件（不含软链）：`.installed` 标记和关键锚点判定时防软链伪装。 */
    fun isPlainRegularFile(file: File): Boolean =
        runCatching { Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS) }.getOrDefault(false)

    /** NOFOLLOW 是否存在（断链软链也算存在，便于连同软链本身一起清掉）。 */
    fun existsNoFollow(file: File): Boolean =
        runCatching {
            Files.readAttributes(file.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
            true
        }.getOrDefault(false)

    fun linkTarget(file: File): String? = runCatching { Files.readSymbolicLink(file.toPath()).toString() }.getOrNull()

    /**
     * 原子替换 [link] 为指向 [target] 的软链。目标以相对路径传入时相对于链接所在目录。
     * 已有普通文件或目录时拒绝（返回 false，不删它）；已有软链或不存在时替换。
     * 临时链接用唯一随机名，发布前再确认 [link] 仍不是普通文件/目录。
     */
    fun replace(link: File, target: String): Boolean {
        val parent = link.parentFile ?: return false
        if (!parent.isDirectory && !parent.mkdirs()) return false
        if (!isSymlink(link) && link.exists()) return false
        val tmp = File(parent, ".${link.name}.tmp-${UUID.randomUUID()}")
        if (tmp.exists() || isSymlink(tmp)) return false
        try {
            Files.createSymbolicLink(tmp.toPath(), Paths.get(target))
        } catch (_: Throwable) {
            return false
        }
        return try {
            // 建好临时链接后、发布前再检查一次：绝不用 rename 覆盖普通文件/目录。
            if (!isSymlink(link) && link.exists()) {
                runCatching { if (isSymlink(tmp)) tmp.delete() }
                return false
            }
            try {
                Files.move(
                    tmp.toPath(),
                    link.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE,
                )
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(tmp.toPath(), link.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
            true
        } catch (_: Throwable) {
            // 只清理我们自己刚建出来的软链；普通文件绝不动。
            runCatching { if (isSymlink(tmp)) tmp.delete() }
            false
        }
    }

    /**
     * 删除文件或目录树；全程 lstat（NOFOLLOW）判类型，遇到软链只 unlink 链接本身、绝不跟随进目标。返回是否删除干净。
     * 目录先补属主 rwx 再列子项（否则 0555 只读目录里的只读文件删不动），目录自身最后删；子项失败聚合到返回值不短路。
     */
    fun deleteTree(file: File): Boolean {
        val path = runCatching { file.toPath() }.getOrNull() ?: return false
        val attrs = try {
            Files.readAttributes(path, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        } catch (_: java.nio.file.NoSuchFileException) {
            return true // 本来就不存在，无需删除
        } catch (_: Throwable) {
            return false // lstat 失败不能假装已删干净
        }

        if (attrs.isSymbolicLink || !attrs.isDirectory) {
            // POSIX 下 unlink 文件只看父目录写权限，不需要给文件 chmod；Files.delete 对软链只删链接。
            runCatching { Files.deleteIfExists(path) }
            return !existsNoFollow(file)
        }

        file.setReadable(true, false)
        file.setWritable(true, false)
        file.setExecutable(true, false)
        val children = file.listFiles() ?: return false
        var allOk = true
        for (child in children) {
            if (!deleteTree(child)) allOk = false
        }
        file.setWritable(true, false)
        runCatching { Files.deleteIfExists(path) }
        return allOk && !existsNoFollow(file)
    }

    /** 递归检查整棵树：只允许普通目录和普通文件，遇到任何软链/非普通文件立刻拒绝。 */
    private fun checkTreeNoSymlinks(current: File, label: String) {
        if (isSymlink(current)) throw IllegalStateException("$label 含符号链接，拒绝处理：${current.path}")
        if (!current.isDirectory) throw IllegalStateException("$label 含非目录项，拒绝处理：${current.path}")
        val entries = current.listFiles() ?: throw IllegalStateException("$label 无法读取目录：${current.path}")
        for (entry in entries) {
            if (isSymlink(entry)) throw IllegalStateException("$label 含符号链接，拒绝处理：${entry.path}")
            if (entry.isDirectory) checkTreeNoSymlinks(entry, label)
            else if (!entry.isFile) throw IllegalStateException("$label 含非普通文件，拒绝处理：${entry.path}")
        }
    }

    /**
     * 把目录下的普通文件设为只读；[keepWritable] 里的文件名（如 .installed）跳过。
     * 先递归检查（不跟随任何目录/文件软链）；发现软链就抛出 IllegalStateException，且不 chmod 任何文件。
     * 返回新设只读的文件数。
     */
    fun makeFilesReadOnly(dir: File, keepWritable: Set<String> = emptySet()): Int {
        if (isSymlink(dir)) throw IllegalStateException("工具链目录是符号链接，拒绝处理：${dir.path}")
        if (!dir.isDirectory) throw IllegalStateException("工具链目录不存在或不是目录：${dir.path}")
        checkTreeNoSymlinks(dir, "工具链数据")
        var count = 0
        fun chmodTree(current: File) {
            val entries = current.listFiles() ?: throw IllegalStateException("无法读取目录：${current.path}")
            for (entry in entries) {
                // 双检：检查与 chmod 之间若出现软链也拒绝，不进入。
                if (isSymlink(entry)) throw IllegalStateException("工具链数据含符号链接，拒绝处理：${entry.path}")
                if (entry.isDirectory) {
                    chmodTree(entry)
                } else if (entry.isFile && entry.name !in keepWritable && entry.canWrite()) {
                    if (entry.setReadOnly()) count++
                }
            }
        }
        chmodTree(dir)
        return count
    }

    /**
     * 把已完整准备好的 staging 目录 [source] 原子发布到 [target]：
     * 已有 [target] 先 rename 到同父目录的备份，再把 [source] rename 就位；失败回滚备份，成功后 NOFOLLOW 清掉备份。
     */
    fun replaceDirectory(source: File, target: File): Boolean {
        val parent = target.parentFile ?: return false
        if (!source.isDirectory || isSymlink(source)) return false
        if (!parent.isDirectory && !parent.mkdirs()) return false
        val backup = File(parent, ".${target.name}.backup-${UUID.randomUUID()}")
        var movedOld = false
        try {
            if (isSymlink(target) || target.exists()) {
                try {
                    Files.move(target.toPath(), backup.toPath(), StandardCopyOption.ATOMIC_MOVE)
                } catch (_: AtomicMoveNotSupportedException) {
                    Files.move(target.toPath(), backup.toPath())
                }
                movedOld = true
            }
            try {
                Files.move(source.toPath(), target.toPath(), StandardCopyOption.ATOMIC_MOVE)
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(source.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
            if (movedOld) deleteTree(backup)
            return true
        } catch (_: Throwable) {
            if (movedOld && (!target.exists() || isSymlink(target)) && (backup.exists() || isSymlink(backup))) {
                runCatching { Files.move(backup.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING) }
            }
            return false
        }
    }
}
