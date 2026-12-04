package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.engine.FileAccessScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException

/** 新建工作区的规则（`docs/01` 第 42 条）：建在 App 目录下、能导入的范围跟着文件访问权限、复制文件夹。 */
class WorkspaceCreatorTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun `the project name falls back to the default`() {
        assertEquals(WorkspaceCreator.DEFAULT_PROJECT_NAME, WorkspaceCreator.projectName("   "))
        assertEquals(WorkspaceCreator.DEFAULT_PROJECT_NAME, "新项目")
        assertEquals("我的项目", WorkspaceCreator.projectName("  我的项目 "))
    }

    @Test
    fun `a new workspace directory name never collides`() {
        val taken = setOf("ws-aaaaaaaa", "ws-bbbbbbbb")
        // 前两次给出的名字都被占了，第三次才空着。
        val names = ArrayDeque(listOf("ws-aaaaaaaa", "ws-bbbbbbbb", "ws-cccccccc"))
        assertEquals("ws-cccccccc", WorkspaceCreator.newWorkspaceName(taken) { names.removeFirst() })
        assertEquals("ws-zzzzzzzz", WorkspaceCreator.newWorkspaceName(emptySet()) { "ws-zzzzzzzz" })
        assertEquals("ws-", WorkspaceCreator.randomWorkspaceName().take(3))
        assertEquals(11, WorkspaceCreator.randomWorkspaceName().length)
    }

    @Test
    fun `importing follows the file access permission and scope`() {
        // 没开「所有文件访问」：没有导入。
        assertNull(WorkspaceCreator.importRoot(allFilesGranted = false, scope = FileAccessScope.Storage))
        assertNull(WorkspaceCreator.importRoot(allFilesGranted = false, scope = FileAccessScope.Downloads))
        // 整个存储：从共享存储的根开始选。
        assertEquals(File("/storage/emulated/0"), WorkspaceCreator.importRoot(allFilesGranted = true, scope = FileAccessScope.Storage))
        // 仅 Download 文件夹：只能从 Download 里选。
        assertEquals(File("/storage/emulated/0/Download"), WorkspaceCreator.importRoot(allFilesGranted = true, scope = FileAccessScope.Downloads))
    }

    @Test
    fun `isWithin does not let dot-dot escape`() {
        val root = temporary.newFolder("Download")
        assertTrue(WorkspaceCreator.isWithin(root, root))
        val inside = File(root, "a").apply { mkdir() }
        assertTrue(WorkspaceCreator.isWithin(root, inside))
        assertFalse(WorkspaceCreator.isWithin(root, requireNotNull(inside.parentFile).parentFile))
        // 名字开头相同但不是下面的东西：不算。
        assertFalse(WorkspaceCreator.isWithin(root, File(root.path + "-extra")))
    }

    @Test
    fun `copying a folder brings its files over and skips symbolic links`() {
        val source = temporary.newFolder("source")
        File(source, "one.txt").writeText("1")
        File(source, "sub").mkdir()
        File(File(source, "sub"), "two.txt").writeText("2")
        File(source, ".hidden").mkdir()
        File(File(source, ".hidden"), "secret").writeText("s")
        val target = temporary.newFolder("target")
        var reported = 0
        val copied = WorkspaceCreator.copyInto(source, target, onProgress = { reported = it })
        assertEquals(3, copied)
        assertEquals(3, reported)
        assertEquals("1", File(target, "one.txt").readText())
        assertEquals("2", File(File(target, "sub"), "two.txt").readText())
        assertEquals("s", File(File(target, ".hidden"), "secret").readText())
        // 符号链接跳过（能建的话）。
        val link = File(source, "link")
        if (link.exists() || !runCatching { java.nio.file.Files.createSymbolicLink(link.toPath(), File(temporary.root, "elsewhere").toPath()) }.isFailure) {
            val again = temporary.newFolder("target-again")
            val count = WorkspaceCreator.copyInto(source, again)
            assertFalse(File(again, "link").exists())
            assertEquals(3, count)
        }
    }

    @Test
    fun `the folder browser lists folders only sorted and without hidden ones`() {
        val dir = temporary.newFolder("browse")
        File(dir, "zeta").mkdir()
        File(dir, "Alpha").mkdir()
        File(dir, ".cache").mkdir()
        File(dir, "file.txt").writeText("x")
        assertEquals(listOf("Alpha", "zeta"), WorkspaceCreator.listFolders(dir).map { it.name })
        // 读不了的目录（是个文件）当作没有。
        assertTrue(WorkspaceCreator.listFolders(File(dir, "file.txt")).isEmpty())
    }

    @Test(expected = IOException::class)
    fun `copying from an unreadable folder fails loudly`() {
        WorkspaceCreator.copyInto(File(temporary.root, "no-such-folder"), temporary.newFolder("target"))
    }
}
