package com.tangzhuo.zcode.data

import android.content.Context
import com.tangzhuo.zcode.engine.EnginePaths
import java.io.File
import java.io.IOException
import java.nio.file.DirectoryIteratorException
import java.nio.file.Files
import java.nio.file.Path

/**
 * 每个**项目**自己的工具缓存（1.5.9）：Go 下载的依赖和编译缓存、Rust 下载的依赖、JDK / Kotlin / Gradle 这些
 * 项目级依赖（1.6.0，放在 `<缓存>/deps/<包名>`）……
 *
 * 用户 2026-12-08 定：所有工具一致起来，方便管理——这些缓存和每个项目自己的 `node_modules` 一样是**项目级**的，
 * 清理统一在「设置 → 项目管理」，一个项目一个清理按钮。但不放进项目文件夹：那会在项目里多出几千个缓存文件，
 * 模型的搜索和文件列表都会被刷屏（要屏蔽得改上游代码）。所以放在 `~/.zcode/projects/<名字>/` 下面，一个项目一个子目录。
 *
 * 名字由项目根目录算出来（引擎的 go / cargo 这些 shell 函数按同一个算法算，见 engine/project-tools.mjs），
 * 子目录里有一个 `project` 文件记着它属于哪个项目。这里对回项目时**按这个文件里的路径**比（比规范路径），
 * 不重新算名字：安卓上 App 目录有 `/data/user/0/<包名>` 和 `/data/data/<包名>` 两种写法，重新算容易对不上。
 *
 * 清理不自动做：和依赖一样，由用户看着大小自己点。项目删掉之后留下的缓存在「项目管理」里单独列出来。
 *
 * P0-4（1.7.8）外层策略保持并加固：
 *  - 桶本身、`project` 顶层标记保留；最外层软链（桶或父容器是软链）不扫不删；
 *  - 扫描/统计走单次 lstat（NOFOLLOW），`directorySize` 连顶层普通文件也正确统计；
 *  - `cleanWithHook` 直接累加共享 NOFOLLOW 原语返回的真实 `freedBytes`（不再用 before-after 估算），
 *    并通过 [cleanReport] / [cleanReportWithHook] 保留 `failed` 供界面提示「部分未清理」，不显示成无可清理。
 */
object ProjectCaches {
    /** 不属于任何项目时用的那一桶（引擎给的不经 shell 函数直接调用 go 时的兜底值，见 EngineEnv）。 */
    const val DEFAULT = "default"

    fun root(context: Context): File = File(EnginePaths.homeDir(context), ".zcode/projects")

    /** 一个缓存目录：[dir] 是 `~/.zcode/projects/` 下的子目录，[project] 是 `project` 文件里记的项目根目录（没有就是 null）。 */
    class Entry(val dir: File, val project: String?)

    /** 名字这一位是不是算法会算出来的样子（16 位十六进制）或者默认桶。别的名字不是我们建的，不碰。 */
    private fun isOursName(name: String): Boolean =
        name == DEFAULT || (name.length == 16 && name.all { it in "0123456789abcdef" })

    /** 读取顶层 `project` 标记：先 lstat 一次（NOFOLLOW）确认是普通文件且非软链才读文本；软链/特殊文件/异常一律 null。 */
    private fun readProjectMarker(dirPath: Path): String? {
        val marker = dirPath.resolve(PROJECT_FILE)
        val attrs = lstatOrNull(marker) ?: return null
        if (attrs.isSymbolicLink || !attrs.isRegularFile) return null
        return runCatching { marker.toFile().readText().trim() }.getOrNull()
    }

    fun all(root: File): List<Entry> {
        val rootPath = runCatching { root.toPath() }.getOrNull() ?: return emptyList()
        val rootAttrs = lstatOrNull(rootPath) ?: return emptyList()
        if (rootAttrs.isSymbolicLink || !rootAttrs.isDirectory) return emptyList()
        val children = try {
            Files.newDirectoryStream(rootPath).use { stream -> stream.map { it }.toList() }
        } catch (_: IOException) {
            return emptyList()
        } catch (_: SecurityException) {
            return emptyList()
        } catch (_: DirectoryIteratorException) {
            return emptyList()
        }
        val result = ArrayList<Entry>()
        for (child in children) {
            val name = child.fileName?.toString() ?: continue
            if (!isOursName(name)) continue
            // 每个候选桶目录只 lstat 一次：软链桶或普通文件桶跳过，绝不跟随。
            val attrs = lstatOrNull(child) ?: continue
            if (attrs.isSymbolicLink || !attrs.isDirectory) continue
            result.add(Entry(child.toFile(), readProjectMarker(child)))
        }
        return result
    }

    /** 安卓上 /data/user/0/<包名> 与 /data/data/<包名> 是同一处：统一成 /data/data 写法再比较/记录。 */
    internal fun normalizeProjectPath(path: String): String {
        if (path == "/data/user/0") return "/data/data"
        if (path.startsWith("/data/user/0/")) return "/data/data" + path.removePrefix("/data/user/0")
        return path
    }

    private fun canonical(path: String): String {
        val normalized = normalizeProjectPath(path)
        val normalizedFile = runCatching { File(normalized) }.getOrNull() ?: return normalized
        // 不存在或 canonical 失败时也先用 File.path 去掉尾斜杠等冗余形式，避免 /data/data/x 与 /data/data/x/ 不相等。
        return runCatching { normalizedFile.canonicalPath }.getOrDefault(normalizedFile.path)
    }

    /** 属于 [projectPath] 这个项目的缓存目录。 */
    fun forProject(root: File, projectPath: String): List<Entry> {
        val target = canonical(projectPath)
        return all(root).filter { entry -> entry.project != null && canonical(entry.project) == target }
    }

    /**
     * 不属于 [living] 里任何一个项目的缓存：项目目录已经不在了，或者记下的项目对不上任何还在的项目。
     * [project] 为空的那一桶（默认桶）不在其列——只要它占了地方就单独列一行。
     */
    fun orphans(root: File, living: List<String>): List<Entry> {
        val known = living.map(::canonical).toSet()
        return all(root).filter { entry ->
            val owner = entry.project ?: return@filter false
            canonical(owner) !in known || !File(normalizeProjectPath(owner)).exists()
        }
    }

    /** 记「这个缓存属于哪个项目」的那个文件名。清理时留着它，不然清完就认不回项目了。 */
    private const val PROJECT_FILE = "project"

    /** 桶的外层安全核对（size 用）：桶本身与父目录都必须 lstat 确认非软链，且桶是真实目录。 */
    private fun bucketDirVerified(dir: File): Path? {
        val dirPath = runCatching { dir.toPath() }.getOrNull() ?: return null
        if (dirPath.parent == null) return null
        val dirAttrs = lstatOrNull(dirPath) ?: return null
        if (dirAttrs.isSymbolicLink || !dirAttrs.isDirectory) return null
        val parentPath = dirPath.parent ?: return null
        val parentAttrs = lstatOrNull(parentPath) ?: return null
        if (parentAttrs.isSymbolicLink || !parentAttrs.isDirectory) return null
        return dirPath
    }

    /** 有多大；目录还不存在算 0。不算记项目路径的那个小文件（它不是缓存），软链不跟不计，顶层普通文件也计入。 */
    fun size(entry: Entry): Long {
        val dirPath = bucketDirVerified(entry.dir) ?: return 0L
        val children = try {
            Files.newDirectoryStream(dirPath).use { stream ->
                stream.map { it }.filter { p -> p.fileName?.toString() != PROJECT_FILE }.toList()
            }
        } catch (_: Exception) {
            return 0L
        }
        // directorySize 对每个子项根只做一次 lstat（顶层普通文件也返回 size to 1），这里不再重复 lstat 子项。
        return children.sumOf { directorySize(it.toFile()).first }
    }

    /**
     * 清掉桶内缓存（保留桶本身与顶层 `project` 标记），返回本次实际删掉的普通文件逻辑字节。
     * 直接累加共享 NOFOLLOW 原语的 `freedBytes`，不再用 `before - after`（避免顶层文件删除/并发写入时报 0 或虚报）。
     */
    fun clean(entry: Entry): Long = cleanReport(entry).freedBytes

    fun cleanReport(entry: Entry): StorageCleanResult = cleanReportWithHook(entry, { false }, {})

    internal fun cleanWithHook(entry: Entry, failOn: (Path) -> Boolean): Long =
        cleanReportWithHook(entry, failOn, {}).freedBytes

    internal fun cleanReportWithHook(
        entry: Entry,
        failOn: (Path) -> Boolean,
        beforeDirChmod: (Path) -> Unit = {},
    ): StorageCleanResult {
        val rawPath = runCatching { entry.dir.toPath().toAbsolutePath().normalize() }.getOrNull()
            ?: return StorageCleanResult(0L, failed = true)
        if (rawPath.parent == null) return StorageCleanResult(0L, failed = true) // root="/" 直接拒绝，绝不展开根目录子项

        val dirAttrs = lstatOrNull(rawPath)
        if (dirAttrs == null) {
            // 桶不存在：没有可清理的东西（不算部分失败；NUL/非法路径在上面 rawPath 已拦截）。
            return StorageCleanResult(0L, failed = false)
        }
        if (dirAttrs.isSymbolicLink || !dirAttrs.isDirectory) {
            return StorageCleanResult(0L, failed = true) // 桶被换成软链/文件：安全拒绝，外层保留 failed 提示部分未清理
        }
        val parentPath = rawPath.parent
        val parentAttrs = if (parentPath != null) lstatOrNull(parentPath) else null
        if (parentPath == null || parentAttrs == null || parentAttrs.isSymbolicLink || !parentAttrs.isDirectory) {
            return StorageCleanResult(0L, failed = true)
        }

        val targets = try {
            Files.newDirectoryStream(rawPath).use { stream ->
                stream.map { it }.filter { p -> p.fileName?.toString() != PROJECT_FILE }.toList()
            }
        } catch (_: Exception) {
            return StorageCleanResult(0L, failed = true)
        }

        var freed = 0L
        var failed = false
        for (target in targets) {
            // 不在外层预先 lstat 再删：直接交给原语，原语逐项 lstat 一次决定 unlink 类型，避免双重 lstat 与额外换链窗口。
            val result = deleteTreeNoFollowWithChmodHook(target.toFile(), failOn = failOn, beforeDirChmod = beforeDirChmod)
            freed += result.freedBytes
            if (result.failed) failed = true
        }
        return StorageCleanResult(freed, failed)
    }
}
