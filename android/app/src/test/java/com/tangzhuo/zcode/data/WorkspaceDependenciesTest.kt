package com.tangzhuo.zcode.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

/**
 * 项目依赖的计算和清理（用户 2026-12-07 要求：手机空间被 node_modules 撑爆时能看见、能清）。
 *
 * 要钉住的是**边界**：只动依赖目录，会话记录和项目文件一律不碰；清理前核对路径，别被 `..` 带出去。
 */
class WorkspaceDependenciesTest {
    @get:Rule
    val temp = TemporaryFolder()

    private fun file(dir: File, path: String, bytes: Int = 10): File {
        val target = File(dir, path)
        target.parentFile?.mkdirs()
        target.writeBytes(ByteArray(bytes))
        return target
    }

    @Test
    fun `only dependency directories count as dependencies`() {
        assertTrue(WorkspaceDependencies.isDependency("node_modules"))
        assertTrue(WorkspaceDependencies.isDependency("node_modules/react/index.js"))
        assertTrue(WorkspaceDependencies.isDependency("packages/app/node_modules/x"))
        assertTrue(WorkspaceDependencies.isDependency(".venv/lib/python3.12/site.py"))
        // 项目自己的文件和名字里带 node_modules 的普通文件都不算。
        assertFalse(WorkspaceDependencies.isDependency("src/index.ts"))
        assertFalse(WorkspaceDependencies.isDependency("README.md"))
        assertFalse(WorkspaceDependencies.isDependency("docs/node_modules.md"))
        assertFalse(WorkspaceDependencies.isDependency(""))
    }

    @Test
    fun `size counts what is inside the dependency directories`() {
        val workspace = temp.newFolder("proj")
        file(workspace, "node_modules/a/index.js", 100)
        file(workspace, "node_modules/b/index.js", 200)
        file(workspace, "src/main.kt", 5_000)
        // 项目文件不算进依赖。
        assertEquals(300L to 2, WorkspaceDependencies.size(workspace))
    }

    @Test
    fun `cleaning removes only the dependency directories`() {
        val workspace = temp.newFolder("proj")
        file(workspace, "node_modules/a/index.js", 100)
        file(workspace, "src/main.kt", 5_000)
        file(workspace, "README.md", 20)
        val freed = WorkspaceDependencies.clean(workspace)
        assertEquals(100L, freed)
        assertFalse(File(workspace, "node_modules").exists())
        // 项目文件一个都不能少。
        assertTrue(File(workspace, "src/main.kt").isFile)
        assertTrue(File(workspace, "README.md").isFile)
    }

    @Test
    fun `cleaning a workspace without dependencies changes nothing`() {
        val workspace = temp.newFolder("proj")
        file(workspace, "src/main.kt", 5_000)
        assertEquals(0L, WorkspaceDependencies.clean(workspace))
        assertTrue(File(workspace, "src/main.kt").isFile)
    }

    @Test
    fun `sizes are shown in a readable unit`() {
        assertEquals("512 B", formatBytes(512))
        assertEquals("1.00 KB", formatBytes(1024))
        assertEquals("48.0 KB", formatBytes(48 * 1024))
        assertEquals("312 MB", formatBytes(312L * 1024 * 1024))
        assertEquals("1.20 GB", formatBytes((1.2 * 1024 * 1024 * 1024).toLong()))
    }
}
