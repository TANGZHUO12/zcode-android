package com.tangzhuo.zcode.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

/**
 * 「应用文档」的判定和安全删除（用户 2026-12-08 提的）。重点钉两件事：
 * 受保护的东西界面上没有入口、删除函数也拒绝；每一条被拒绝的情况下，磁盘上的文件确实还在。
 */
class AppDocumentsTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private fun file(parent: File, path: String, text: String = "x"): File {
        val target = File(parent, path)
        target.parentFile.mkdirs()
        target.writeText(text)
        return target
    }

    private fun workspace(name: String = "ws-1a2b3c4d"): File = temporary.newFolder("workspaces", name)

    @Test
    fun `protected paths are judged by the first segment`() {
        assertEquals(AppDocProtection.Root, protectionOf(""))
        assertEquals(AppDocProtection.Root, protectionOf("/"))
        assertEquals(AppDocProtection.ProjectConfig, protectionOf(".zcode"))
        assertEquals(AppDocProtection.ProjectConfig, protectionOf(".zcode/mcp/a/b/c.json"))
        assertEquals(AppDocProtection.Git, protectionOf(".git/HEAD"))
        assertEquals(AppDocProtection.Dependency, protectionOf("node_modules"))
        assertEquals(AppDocProtection.Dependency, protectionOf("packages/app/node_modules/x/index.js"))
        assertEquals(AppDocProtection.Dependency, protectionOf(".venv/bin/python"))
        // 长得像、但不是路径段的不算。
        assertNull(protectionOf("docs/node_modules.md"))
        assertNull(protectionOf(".zcode-notes.txt"))
        assertNull(protectionOf("src/main.c"))
        assertNull(protectionOf("build"))
    }

    @Test
    fun `only app-created workspace names count`() {
        assertTrue(isWorkspaceName("default"))
        assertTrue(isWorkspaceName("ws-1a2b3c4d"))
        assertFalse(isWorkspaceName("Default"))
        assertFalse(isWorkspaceName("ws-1a2b3c4"))
        assertFalse(isWorkspaceName("ws-zzzzzzzz"))
        assertFalse(isWorkspaceName("my-project"))
    }

    @Test
    fun `deletes a file and a folder inside the workspace`() {
        val workspaces = temporary.newFolder("workspaces")
        val workspace = workspace()
        val file = file(workspace, "src/a.c")
        file(workspace, "build/deep/out.o")

        val first = deleteAppDoc(workspaces, workspace, "src/a.c")
        assertTrue(first.error, first.ok)
        assertEquals(1L, first.freed)
        assertFalse(file.exists())

        val second = deleteAppDoc(workspaces, workspace, "build")
        assertTrue(second.error, second.ok)
        assertEquals(1, second.files)
        assertFalse(File(workspace, "build").exists())
        assertTrue(File(workspace, "src").isDirectory)
    }

    @Test
    fun `everything protected is refused and stays on disk`() {
        val workspaces = temporary.newFolder("workspaces")
        val workspace = workspace()
        val kept = listOf(
            "",
            ".",
            "..",
            ".zcode/settings.json",
            ".zcode/skills/a/b/c.txt",
            ".git/config",
            ".git/objects/ab/cdef",
            "node_modules/left-pad/index.js",
            "packages/app/node_modules/x/index.js",
            ".venv/pyvenv.cfg",
        ).associateWith { path -> if (path.isNotEmpty() && path != "." && path != "..") file(workspace, path) else workspace }

        for ((relative, target) in kept) {
            val result = deleteAppDoc(workspaces, workspace, relative)
            assertNotNull("「$relative」应当被拒绝", result.error)
            assertTrue("「$relative」被拒绝之后必须还在：${target.path}", target.exists())
        }
    }

    @Test
    fun `paths that try to escape are refused`() {
        val workspaces = temporary.newFolder("workspaces")
        val workspace = workspace()
        val outside = file(temporary.root, "outside/secret.txt")
        for (relative in listOf("../outside/secret.txt", "a/../../outside/secret.txt", outside.absolutePath, "/data/data")) {
            val result = deleteAppDoc(workspaces, workspace, relative)
            assertNotNull("「$relative」应当被拒绝", result.error)
        }
        assertTrue(outside.exists())
    }

    @Test
    fun `a workspace outside the workspace folder or with another name is refused`() {
        val workspaces = temporary.newFolder("workspaces")
        val elsewhere = temporary.newFolder("elsewhere", "default")
        val victim = file(elsewhere, "a.txt")
        assertNotNull(deleteAppDoc(workspaces, elsewhere, "a.txt").error)
        assertTrue(victim.exists())

        val oddName = temporary.newFolder("workspaces", "not-mine")
        val other = file(oddName, "b.txt")
        assertNotNull(deleteAppDoc(workspaces, oddName, "b.txt").error)
        assertTrue(other.exists())
    }

    @Test
    fun `nothing is deleted while a task is running in the workspace`() {
        val workspaces = temporary.newFolder("workspaces")
        val workspace = workspace()
        val target = file(workspace, "notes.txt")
        val result = deleteAppDoc(workspaces, workspace, "notes.txt") { true }
        assertNotNull(result.error)
        assertTrue(target.exists())
    }

    @Test
    fun `symlinks are removed but never followed`() {
        val workspaces = temporary.newFolder("workspaces")
        val workspace = workspace()
        val outsideDir = temporary.newFolder("outside")
        val outsideFile = file(outsideDir, "keep.txt")

        // 工作区里一个指向外面文件夹的链接：顺着链接去删外面的文件，要被拒。
        val link = File(workspace, "escape")
        Files.createSymbolicLink(link.toPath(), outsideDir.toPath())
        val through = deleteAppDoc(workspaces, workspace, "escape/keep.txt")
        assertNotNull(through.error)
        assertTrue(outsideFile.exists())

        // 删一个装着「指向外面的链接」的文件夹：链接本身没了，外面那个文件夹和里面的东西原样。
        val holder = file(workspace, "holder/readme.txt").parentFile
        Files.createSymbolicLink(File(holder, "to-outside").toPath(), outsideDir.toPath())
        val result = deleteAppDoc(workspaces, workspace, "holder")
        assertTrue(result.error, result.ok)
        assertFalse(holder.exists())
        assertTrue(outsideDir.isDirectory)
        assertTrue(outsideFile.exists())
    }

    @Test
    fun `workspaces are listed with their project state and the default one first`() {
        val parent = temporary.newFolder("workspaces")
        val default = parent.resolve("default").apply { mkdirs() }
        val used = parent.resolve("ws-00000001").apply { mkdirs() }
        val removed = parent.resolve("ws-00000002").apply { mkdirs() }
        val orphan = parent.resolve("ws-00000003").apply { mkdirs() }
        parent.resolve("not-a-workspace").mkdirs()
        File(parent, "loose.txt").writeText("x")
        used.setLastModified(3_000)
        removed.setLastModified(2_000)
        orphan.setLastModified(4_000)

        val rows = scanWorkspaces(
            parent,
            active = listOf("我的项目" to used.path),
            removedRoots = setOf(removed.path),
            sessionsByRoot = mapOf(used.path to 4),
        )

        assertEquals(listOf("default", "ws-00000003", "ws-00000001", "ws-00000002"), rows.map { it.dir.name })
        assertTrue(rows.first().isDefault)
        assertEquals("我的项目", rows[2].projectName)
        assertEquals(4, rows[2].sessions)
        assertEquals(AppWorkspaceState.Active, rows[2].state)
        assertEquals(AppWorkspaceState.Removed, rows[3].state)
        assertEquals(AppWorkspaceState.Orphan, rows[1].state)
        assertNull(rows[1].projectName)
    }

    @Test
    fun `listing puts folders first and respects search hidden files and sort`() {
        val dir = temporary.newFolder("listing")
        val big = file(dir, "big.bin", "aaaaa")
        val small = file(dir, "small.txt", "a")
        val code = file(dir, "Zed.c")
        val folder = dir.resolve("alpha").apply { mkdirs() }
        val hidden = file(dir, ".secret")

        assertEquals(listOf("alpha", "big.bin", "small.txt", "Zed.c"), listAppDocs(dir, showHidden = false, query = "", sort = AppDocSort.Name).map { it.name })
        assertEquals(listOf("alpha", ".secret", "big.bin", "small.txt", "Zed.c"), listAppDocs(dir, showHidden = true, query = "", sort = AppDocSort.Name).map { it.name })
        // 搜索不分大小写；名字的先后也不分大小写（点开头的排最前）。
        assertEquals(listOf(".secret", "small.txt"), listAppDocs(dir, showHidden = true, query = "S", sort = AppDocSort.Name).map { it.name })
        assertEquals(listOf("alpha", "big.bin", ".secret", "small.txt", "Zed.c"), listAppDocs(dir, showHidden = true, query = "", sort = AppDocSort.Size).map { it.name })

        // 按修改时间：最新的在前。四个文件各标一个明确的时间，不靠创建时的先后。
        big.setLastModified(2_000_000)
        code.setLastModified(3_000_000)
        hidden.setLastModified(4_000_000)
        small.setLastModified(9_000_000)
        assertEquals(listOf("alpha", "small.txt", ".secret", "Zed.c", "big.bin"), listAppDocs(dir, showHidden = true, query = "", sort = AppDocSort.Time).map { it.name })

        val entry = listAppDocs(dir, true, "", AppDocSort.Name).first { it.name == "alpha" }
        assertTrue(entry.directory)
        assertTrue(entry.deletable)
        assertTrue(folder.isDirectory)
    }

    @Test
    fun `deleting something that is already gone reports it without touching anything else`() {
        val workspaces = temporary.newFolder("workspaces")
        val workspace = workspace()
        val keep = file(workspace, "keep.txt")
        val result = deleteAppDoc(workspaces, workspace, "gone.txt")
        assertNotNull(result.error)
        assertTrue(keep.exists())
    }
}
