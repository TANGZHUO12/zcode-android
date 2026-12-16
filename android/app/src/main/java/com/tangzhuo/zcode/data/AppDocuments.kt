package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.ui.StringsSettings
import java.io.File
import java.io.IOException
import java.nio.file.Files

/**
 * 「应用文档」（用户 2026-12-08 提的）：管理 App 自己的工作区里的文件——工作区越积越多，要能看、能删。
 *
 * 范围只有 App 私有的工作区（`files/home/.zcode/workspace/default` 和用户自建的 `ws-xxxxxxxx`）。会话记录、引擎、日志
 * 都不在工作区里，这一页天然碰不到；也不碰外部存储。
 *
 * 护栏是两层，缺一不可（用户原话：「一定要做好防火墙，就是用户不能操作」）：
 *  1. 界面上：受保护的东西不给删除入口；
 *  2. 这里：真正删的函数自己再校验一遍，界面哪天有漏洞它也拒绝（设置页是 Kotlin 进程，引擎里的文件护栏管不到它）。
 *
 * 受保护的是：工作区根目录、项目配置 `.zcode/`、版本记录 `.git/`、依赖目录（`node_modules` 这些）。依赖不在这里删——
 * 它是项目级的，只走「项目管理 → 项目依赖」那一个入口，不要两处两套删除逻辑。
 */

/** 一项为什么受保护。 */
enum class AppDocProtection { Root, ProjectConfig, Git, Dependency }

/** 工作区在项目树里的状态：有项目在用、项目被移除了（目录还在）、或者没有任何项目指向它。 */
enum class AppWorkspaceState { Active, Removed, Orphan }

/** 列表的排序。 */
enum class AppDocSort { Name, Size, Time }

/** 工作区列表里的一行。 */
class AppWorkspace(
    val dir: File,
    val isDefault: Boolean,
    /** 对应项目的名字；对不上项目就是 null，界面显示目录名。 */
    val projectName: String?,
    val sessions: Int,
    val state: AppWorkspaceState,
    val lastModified: Long,
)

/** 工作区里的一项（文件或文件夹）。[relative] 是相对工作区根的路径。 */
class AppDocEntry(val file: File, val relative: String, val directory: Boolean, val size: Long, val modified: Long, val symlink: Boolean) {
    val name: String get() = file.name
    val protection: AppDocProtection? get() = protectionOf(relative)
    val deletable: Boolean get() = protection == null
}

/**
 * 相对工作区根的这条路径受不受保护。按**路径的第一段**判断，所以 `.zcode/a/b/c.txt` 这种深层的也算。
 * 空路径（就是根目录本身）永远受保护。
 */
fun protectionOf(relative: String): AppDocProtection? {
    val path = relative.trim('/')
    if (path.isEmpty()) return AppDocProtection.Root
    return when {
        path == ".zcode" || path.startsWith(".zcode/") -> AppDocProtection.ProjectConfig
        path == ".git" || path.startsWith(".git/") -> AppDocProtection.Git
        WorkspaceDependencies.isDependency(path) -> AppDocProtection.Dependency
        else -> null
    }
}

/** 这个目录名是不是 App 自己的工作区：默认的 `default`，或者新建工作区时生成的 `ws-` 加 8 位十六进制。 */
fun isWorkspaceName(name: String): Boolean =
    name == "default" || (name.length == 11 && name.startsWith("ws-") && name.drop(3).all { it.isDigit() || it in 'a'..'f' })

/** [candidate] 是不是在 [root] 之下（不含根本身）。两边都按规范路径比，`..` 和符号链接骗不过去。 */
private fun strictlyUnder(root: String, candidate: String): Boolean = candidate.startsWith(root.trimEnd('/') + "/")

/** 两条路径指的是不是同一个地方（按规范路径比：/data/user/0/… 和 /data/data/… 是同一处）。 */
private fun samePlace(a: File, b: File): Boolean = runCatching { a.canonicalFile == b.canonicalFile }.getOrDefault(false)

/**
 * 列出所有工作区，并和项目树对上（项目名、会话数、项目还在不在）。默认工作区排最前，其余按最近修改排。
 * [active] 是还在的项目（名字 → 主目录），[removedRoots] 是被移除的项目留下的主目录：项目「移除」是软删除，
 * 磁盘上的目录还在，正是这一页要让人看见的东西。读不了目录就当没有。
 */
fun scanWorkspaces(parent: File, active: List<Pair<String, String>>, removedRoots: Set<String>, sessionsByRoot: Map<String, Int>): List<AppWorkspace> {
    val dirs = parent.listFiles()?.filter { it.isDirectory } ?: return emptyList()
    val rows = dirs.filter { isWorkspaceName(it.name) }.map { dir ->
        val hit = active.firstOrNull { (_, root) -> samePlace(File(root), dir) }
        val state = when {
            hit != null -> AppWorkspaceState.Active
            removedRoots.any { samePlace(File(it), dir) } -> AppWorkspaceState.Removed
            else -> AppWorkspaceState.Orphan
        }
        AppWorkspace(
            dir = dir,
            isDefault = dir.name == "default",
            projectName = hit?.first,
            sessions = sessionsByRoot.entries.firstOrNull { (root, _) -> samePlace(File(root), dir) }?.value ?: 0,
            state = state,
            lastModified = dir.lastModified(),
        )
    }
    return rows.sortedWith(compareByDescending<AppWorkspace> { it.isDefault }.thenByDescending { it.lastModified })
}

/** 列一个文件夹里的东西：目录在前；[query] 按名字过滤（不分大小写）；不显示隐藏文件的除非 [showHidden]。
 *  文件夹的大小不在这里算（要递归，`node_modules` 一算就是几秒），点删除确认时再算。 */
fun listAppDocs(dir: File, showHidden: Boolean, query: String, sort: AppDocSort): List<AppDocEntry> {
    val needle = query.trim()
    val entries = dir.listFiles()?.mapNotNull { file ->
        if (!showHidden && file.name.startsWith(".")) return@mapNotNull null
        if (needle.isNotEmpty() && !file.name.contains(needle, ignoreCase = true)) return@mapNotNull null
        val link = runCatching { Files.isSymbolicLink(file.toPath()) }.getOrDefault(false)
        val directory = !link && file.isDirectory
        AppDocEntry(file, file.name, directory, if (directory) 0L else runCatching { file.length() }.getOrDefault(0L), file.lastModified(), link)
    } ?: return emptyList()
    return sortAppDocs(entries, sort)
}

/** 目录在前；目录之间按名字，文件按选的方式排。名字不分大小写。 */
fun sortAppDocs(entries: List<AppDocEntry>, sort: AppDocSort): List<AppDocEntry> {
    val byName = compareBy<AppDocEntry> { it.name.lowercase() }
    val files: Comparator<AppDocEntry> = when (sort) {
        AppDocSort.Name -> byName
        AppDocSort.Size -> compareByDescending<AppDocEntry> { it.size }.then(byName)
        AppDocSort.Time -> compareByDescending<AppDocEntry> { it.modified }.then(byName)
    }
    return entries.sortedWith(compareBy<AppDocEntry> { !it.directory }.then(files))
}

/** 删除的结果：腾出了多少、删了几个文件；[error] 不是 null 就是被拒绝了（什么都没删）或者中途失败了。 */
class AppDocDeleteResult(val freed: Long, val files: Int, val error: String?) {
    val ok: Boolean get() = error == null
}

private fun refused(reason: String) = AppDocDeleteResult(0L, 0, reason)

/**
 * 删掉工作区里的[relative]（文件或文件夹）。界面上能点到的删除都走这里；它自己把所有条件再查一遍，
 * 任何一条不满足就一个字节都不动地拒绝：
 *  - 必须是 App 自己的工作区（名字是 `default` 或 `ws-xxxxxxxx`，而且在工作区父目录之下）；
 *  - 目标必须严格在工作区之内，不能是根（按规范路径比，`..` 和符号链接骗不过去）；
 *  - 相对路径的第一段不能是受保护的（见 [protectionOf]）；
 *  - 这个工作区里不能有任务在跑（[workspaceBusy]，运行状态由界面提供，因为只有它知道）；
 *  - 递归删的时候**不跟随符号链接**：链接本身删掉，它指向的东西（可能在工作区外面）不碰。
 */
fun deleteAppDoc(
    workspacesDir: File,
    workspace: File,
    relative: String,
    workspaceBusy: () -> Boolean = { false },
): AppDocDeleteResult {
    // 路径只能是工作区里的相对路径：空、绝对路径、带 .. 的都不要。拒绝的理由都是给用户看的，文案在 ui/StringsSettings（APP_DOC_*）。
    val clean = relative.trim('/')
    if (clean.isEmpty() || clean.split('/').any { it.isEmpty() || it == "." || it == ".." }) return refused(StringsSettings.APP_DOC_REFUSE_RELATIVE)
    if (!isWorkspaceName(workspace.name)) return refused(StringsSettings.APP_DOC_REFUSE_NOT_WORKSPACE)
    val parent = runCatching { workspacesDir.canonicalPath }.getOrNull() ?: return refused(StringsSettings.APP_DOC_REFUSE_WORKSPACE_DIR)
    val root = runCatching { workspace.canonicalPath }.getOrNull() ?: return refused(StringsSettings.APP_DOC_REFUSE_WORKSPACE_DIR)
    if (!strictlyUnder(parent, root)) return refused(StringsSettings.APP_DOC_REFUSE_OUTSIDE_DIR)
    when (protectionOf(clean)) {
        AppDocProtection.Root -> return refused(StringsSettings.APP_DOC_REFUSE_ROOT)
        AppDocProtection.ProjectConfig -> return refused(StringsSettings.APP_DOC_REFUSE_CONFIG)
        AppDocProtection.Git -> return refused(StringsSettings.APP_DOC_REFUSE_GIT)
        AppDocProtection.Dependency -> return refused(StringsSettings.APP_DOC_REFUSE_DEPENDENCY)
        null -> Unit
    }
    if (workspaceBusy()) return refused(StringsSettings.APP_DOC_REFUSE_BUSY)
    // 真正动手之前再按文件系统对一遍：目标所在的文件夹必须是工作区或者它下面的（符号链接指到外面的过不了这一关）。
    val target = File(workspace, clean)
    val holder = target.parentFile?.let { runCatching { it.canonicalPath }.getOrNull() } ?: return refused(StringsSettings.APP_DOC_REFUSE_TARGET_DIR)
    if (holder != root && !strictlyUnder(root, holder)) return refused(StringsSettings.APP_DOC_REFUSE_TARGET_OUTSIDE)
    if (!target.exists() && !runCatching { Files.isSymbolicLink(target.toPath()) }.getOrDefault(false)) return refused(StringsSettings.APP_DOC_REFUSE_GONE)
    var freed = 0L
    var count = 0
    fun remove(file: File): String? {
        val isLink = runCatching { Files.isSymbolicLink(file.toPath()) }.getOrDefault(false)
        if (isLink) {
            // 链接：只删链接本身。
            return if (file.delete()) null else StringsSettings.APP_DOC_FAIL_DELETE_LINK.replace("{name}", file.name)
        }
        if (file.isDirectory) {
            // 进任何一层之前都确认它还在工作区里面。
            val real = runCatching { file.canonicalPath }.getOrNull() ?: return StringsSettings.APP_DOC_FAIL_READ.replace("{name}", file.name)
            if (real != root && !strictlyUnder(root, real)) return StringsSettings.APP_DOC_FAIL_OUTSIDE.replace("{name}", file.name)
            for (child in file.listFiles().orEmpty()) remove(child)?.let { return it }
        } else {
            freed += runCatching { file.length() }.getOrDefault(0L)
            count++
        }
        return if (file.delete()) null else StringsSettings.APP_DOC_FAIL_DELETE.replace("{name}", file.name)
    }
    val failure = try {
        remove(target)
    } catch (error: IOException) {
        error.message ?: error.toString()
    } ?: return AppDocDeleteResult(freed, count, null)
    // 中途失败：已经删掉的算删掉了，原因照实报。
    return AppDocDeleteResult(freed, count, failure)
}

/** 删除确认框要显示的：文件多大、文件夹里有多少文件。文件夹按需算（不跟随符号链接）。 */
fun appDocFootprint(entry: AppDocEntry): Pair<Long, Int> =
    if (entry.directory) directorySize(entry.file) else entry.size to 1
