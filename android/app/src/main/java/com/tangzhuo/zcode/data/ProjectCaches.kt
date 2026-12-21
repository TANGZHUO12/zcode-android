package com.tangzhuo.zcode.data

import android.content.Context
import com.tangzhuo.zcode.engine.EnginePaths
import java.io.File
import java.nio.file.Files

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
 */
object ProjectCaches {
    /** 不属于任何项目时用的那一桶（引擎给的不经 shell 函数直接调用 go 时的兜底值，见 EngineEnv）。 */
    const val DEFAULT = "default"

    fun root(context: Context): File = File(EnginePaths.homeDir(context), ".zcode/projects")

    /** 一个缓存目录：[dir] 是 `~/.zcode/projects/` 下的子目录，[project] 是 `project` 文件里记的项目根目录（没有就是 null）。 */
    class Entry(val dir: File, val project: String?)

    /** 名字这一位是不是算法会算出来的样子（16 位十六进制）或者默认桶。别的名字不是我们建的，不碰。 */
    private fun isOurs(dir: File): Boolean = dir.name == DEFAULT || (dir.name.length == 16 && dir.name.all { it in "0123456789abcdef" })

    fun all(root: File): List<Entry> {
        // 根本身是软链就不扫：否则外面某个目录只要起个十六进制的名字，就会被当成我们的项目缓存。
        if (isSymlink(root) || !root.isDirectory) return emptyList()
        return root.listFiles().orEmpty().filter { it.isDirectory && !isSymlink(it) && isOurs(it) }.map { dir ->
            Entry(dir, runCatching {
                File(dir, PROJECT_FILE).takeIf { it.isFile && !isSymlink(it) }?.readText()?.trim()
            }.getOrNull())
        }
    }

    /** 安卓上 /data/user/0/<包名> 与 /data/data/<包名> 是同一处：统一成 /data/data 写法再比较/记录。 */
    internal fun normalizeProjectPath(path: String): String {
        if (path == "/data/user/0") return "/data/data"
        if (path.startsWith("/data/user/0/")) return "/data/data" + path.removePrefix("/data/user/0")
        return path
    }

    private fun canonical(path: String): String {
        val normalized = normalizeProjectPath(path)
        return runCatching { File(normalized).canonicalPath }.getOrDefault(normalized)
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

    /** 有多大；目录还不存在算 0。不算记项目路径的那个小文件（它不是缓存）。 */
    fun size(entry: Entry): Long =
        if (isSymlink(entry.dir) || !entry.dir.isDirectory || entry.dir.parentFile?.let(::isSymlink) == true) 0L
        else entry.dir.listFiles()?.filter { it.name != PROJECT_FILE }?.sumOf { directorySize(it).first } ?: 0L

    private fun isSymlink(file: File): Boolean = Files.isSymbolicLink(file.toPath())

    /** 递归删除缓存，但遇到软链只删链接本身，不跟着它进入目录。 */
    private fun deleteCacheTree(file: File) {
        if (isSymlink(file)) {
            runCatching { file.delete() }
            return
        }
        if (file.isDirectory) file.listFiles().orEmpty().forEach(::deleteCacheTree)
        runCatching { file.setWritable(true, false) }
        runCatching { file.delete() }
    }

    /**
     * 清掉，返回腾出了多少。只动这个缓存目录下面的东西，别的什么都不碰；目录本身留着。
     * Go 默认会把下载下来的依赖设成只读（目录也不许写），所以先把里面的目录和文件都改成可写再删。
     * 缓存里出现软链时只删链接，不跟随——否则会顺着链接改到或删到项目缓存之外。
     * 删到一半失败了，就按「原来多大减去还剩多少」算腾出来的。
     */
    fun clean(entry: Entry): Long {
        if (!entry.dir.isDirectory || isSymlink(entry.dir) || entry.dir.parentFile?.let(::isSymlink) == true) return 0L
        val before = size(entry)
        // 只删缓存本身；记项目路径的 project 文件留着（清完这个目录还认得自己属于谁，下次进项目还能复用）。
        for (target in entry.dir.listFiles().orEmpty().filter { it.name != PROJECT_FILE }) {
            deleteCacheTree(target)
        }
        return before - size(entry)
    }
}
