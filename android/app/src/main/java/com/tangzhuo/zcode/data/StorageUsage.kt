package com.tangzhuo.zcode.data

import java.io.File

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
     * 工作区里所有依赖目录（包括 `packages/app/node_modules` 这种嵌套的），[MAX_DIRS] 个目录以内。
     * 找到了就不再往里走（`node_modules` 里面不会有另一个 `node_modules` 要单独算）。
     */
    private fun dependencyDirs(workspace: File): List<File> {
        val found = ArrayList<File>()
        val stack = ArrayDeque<File>()
        stack.addLast(workspace)
        var visited = 0
        while (stack.isNotEmpty() && visited < MAX_DIRS) {
            val dir = stack.removeLast()
            visited++
            for (child in dir.listFiles().orEmpty()) {
                if (!child.isDirectory || isSymlink(child)) continue
                if (child.name in NAMES) found += child else stack.addLast(child)
            }
        }
        return found
    }

    /**
     * 一个工作区里的依赖有多大：只看根下那几个依赖目录（`node_modules` 之类）。
     * 不跟符号链接：pnpm 会在 `node_modules` 里放一堆链接，跟进去会绕出来、还会把同一份算两遍。
     */
    fun size(workspace: File): Pair<Long, Int> {
        var bytes = 0L
        var files = 0
        for (dir in dependencyDirs(workspace)) {
            val (b, f) = directorySize(dir)
            bytes += b
            files += f
        }
        return bytes to files
    }

    /**
     * 清掉一个工作区的依赖，返回删掉了多大的东西。只删上面那几个目录，别的什么都不碰。
     * 删之前把路径核对一遍：必须在这个工作区下面（挡住 `..` 和符号链接）。
     */
    fun clean(workspace: File): Long {
        val root = runCatching { workspace.canonicalPath }.getOrNull() ?: return 0L
        var freed = 0L
        for (dir in dependencyDirs(workspace)) {
            val real = runCatching { dir.canonicalPath }.getOrNull() ?: continue
            // 必须在工作区下面（挡住 `..` 和符号链接绕出去）。
            if (!real.startsWith(root.trimEnd('/') + "/")) continue
            val (bytes, _) = directorySize(dir)
            runCatching { dir.deleteRecursively() }.onSuccess { freed += bytes }
        }
        return freed
    }

    /** 找依赖目录时最多看这么多层目录，防止有人把整个存储当工作区。 */
    private const val MAX_DIRS = 20_000
}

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

/** 目录有多大：递归累加文件大小。不跟符号链接（免得绕出去，也免得把同一份算两遍）。 */
fun directorySize(dir: File): Pair<Long, Int> {
    var bytes = 0L
    var files = 0
    val stack = ArrayDeque<File>()
    stack.addLast(dir)
    while (stack.isNotEmpty()) {
        val current = stack.removeLast()
        val children = current.listFiles() ?: continue
        for (child in children) {
            if (isSymlink(child)) continue
            if (child.isDirectory) stack.addLast(child) else if (child.isFile) {
                bytes += child.length()
                files++
            }
        }
    }
    return bytes to files
}

/**
 * 是不是符号链接。安卓上 `File.isSymlink` 不可靠，所以用「父目录规范化之后 + 文件名」和它自己的规范路径比：
 * 只有文件本身是链接时两者才不同。不能直接拿绝对路径比——macOS 的临时目录整个在 `/var → /private/var` 下面，
 * 那样比会把所有文件都当成链接（2026-12-07 单测就是这么挂的）。
 */
fun isSymlink(file: File): Boolean = runCatching {
    val parent = file.parentFile?.canonicalPath ?: return false
    file.canonicalPath != File(parent, file.name).path
}.getOrDefault(false)
