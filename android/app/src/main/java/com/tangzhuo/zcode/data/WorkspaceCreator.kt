package com.tangzhuo.zcode.data

import android.content.Context
import com.tangzhuo.zcode.engine.EnginePaths
import com.tangzhuo.zcode.engine.FileAccessScope
import java.io.File
import java.io.IOException

/**
 * 新建工作区（`docs/01` 第 42 条，用户 2026-12-04 定）。
 *
 * 工作区一律建在 App 自己的目录下（`files/home/.zcode/workspace/<目录名>`，和默认工作区并列），不在 App 外部建。
 * 外部的东西由用户自己「导入」进来：把一个外部文件夹的内容复制进新工作区。能导入的范围跟着文件访问权限走——
 * 没开「所有文件访问」就没有导入；开成「整个存储」可以从共享存储的任何地方选；开成「仅 Download 文件夹」只能从 Download 里选。
 * 导入是用户主动把内容拿进 App，进来之后它就是工作区的一部分，受 ZCode 自己的权限和文件访问范围管。
 */
object WorkspaceCreator {
    /** 用户没起名字时的项目名（上游 `defaultName`）。 */
    const val DEFAULT_PROJECT_NAME = "新项目"

    /** 共享存储的根（`/sdcard` 的真实路径）。 */
    const val SHARED_STORAGE_ROOT = "/storage/emulated/0"

    /** 所有内建工作区的父目录：和官方的对话工作区 `~/.zcode/workspace/default` 并列。 */
    fun workspacesDir(context: Context): File = File(EnginePaths.homeDir(context), ".zcode/workspace")

    /** 项目名：去掉两头的空白，空着就是「新项目」。 */
    fun projectName(input: String): String = input.trim().ifEmpty { DEFAULT_PROJECT_NAME }

    /**
     * 新工作区的目录名：`ws-` 加 8 位十六进制，碰上已经存在的就再换一个。
     * [existing] 是父目录下已有的名字。目录名不取用户起的名字（中文名、空格、重名都不好处理），名字只当项目名。
     */
    fun newWorkspaceName(existing: Set<String>, candidate: () -> String): String {
        var name = candidate()
        while (name in existing) name = candidate()
        return name
    }

    /** 能不能导入、从哪里开始选：跟着「所有文件访问」和文件访问范围。返回 null 表示没有导入。 */
    fun importRoot(allFilesGranted: Boolean, scope: FileAccessScope): File? = when {
        !allFilesGranted -> null
        scope == FileAccessScope.Storage -> File(SHARED_STORAGE_ROOT)
        else -> File(SHARED_STORAGE_ROOT, "Download")
    }

    /** [candidate] 是不是 [root] 自己或者它下面的东西（按规范路径比，不接受 `..` 绕出去）。 */
    fun isWithin(root: File, candidate: File): Boolean {
        val rootPath = root.canonicalPath
        val candidatePath = candidate.canonicalPath
        return candidatePath == rootPath || candidatePath.startsWith(rootPath.trimEnd('/') + "/")
    }

    /** 目录浏览器里列出的子文件夹：只列目录，按名字排（不分大小写），隐藏目录不要。读不了就当没有。 */
    fun listFolders(dir: File): List<File> =
        dir.listFiles { file -> file.isDirectory && !file.name.startsWith(".") }
            ?.sortedBy { it.name.lowercase() } ?: emptyList()

    /** 随机生成一个工作区目录名：`ws-` 加 8 位十六进制。 */
    fun randomWorkspaceName(): String = "ws-" + java.util.UUID.randomUUID().toString().replace("-", "").take(8)

    /**
     * 把 [source] 里的内容复制进 [target]（[target] 已存在）。不复制符号链接（它们可能指向别处，也可能绕成环）。
     * 返回复制的文件数；中途失败就抛 [IOException]（调用方负责把建了一半的工作区目录删掉）。
     */
    @Throws(IOException::class)
    fun copyInto(source: File, target: File, onProgress: (copied: Int) -> Unit = {}): Int {
        var copied = 0
        fun copyDir(from: File, to: File) {
            val children = from.listFiles() ?: throw IOException("cannot read ${from.path}")
            for (child in children) {
                val destination = File(to, child.name)
                when {
                    child.isDirectory && !isSymbolicLink(child) -> {
                        if (!destination.isDirectory && !destination.mkdir()) throw IOException("cannot create ${destination.path}")
                        copyDir(child, destination)
                    }
                    child.isFile -> {
                        if (!child.copyTo(destination, overwrite = false).isFile) throw IOException("cannot copy ${child.path}")
                        copied++
                        onProgress(copied)
                    }
                    // 符号链接和其它特殊文件：跳过。
                }
            }
        }
        copyDir(source, target)
        return copied
    }

    private fun isSymbolicLink(file: File): Boolean = runCatching { java.nio.file.Files.isSymbolicLink(file.toPath()) }.getOrDefault(false)
}
