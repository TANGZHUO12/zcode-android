package com.tangzhuo.zcode.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files

/**
 * 每个项目自己的工具缓存（`ProjectCaches`，1.5.9）：按目录里记下的项目路径对回各个项目，
 * 项目删掉之后留下的要认得出来，清的时候只读的文件也要删得掉。
 */
class ProjectCachesTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val names = listOf("0123456789abcdef", "fedcba9876543210")

    private fun bucket(root: File, name: String, project: String?, vararg files: Pair<String, ByteArray>): File {
        val dir = File(root, name).apply { mkdirs() }
        if (project != null) File(dir, "project").writeText(project)
        for ((relative, bytes) in files) {
            val file = File(dir, relative)
            file.parentFile!!.mkdirs()
            file.writeBytes(bytes)
        }
        return dir
    }

    @Test
    fun `only directories we named ourselves are ours`() {
        val root = temporary.newFolder("projects")
        bucket(root, names[0], "/p/甲")
        bucket(root, ProjectCaches.DEFAULT, null)
        temporary.newFolder("projects", "some-other-dir")
        File(root, "0123456789abcg").mkdirs() // 不是十六进制：不是我们建的
        val all = ProjectCaches.all(root).map { it.dir.name }.sorted()
        assertEquals(listOf(ProjectCaches.DEFAULT, names[0]).sorted(), all)
    }

    @Test
    fun `a bucket belongs to the project recorded in it, compared by real path`() {
        val root = temporary.newFolder("projects")
        val project = temporary.newFolder("ws-1")
        bucket(root, names[0], project.path)
        bucket(root, names[1], temporary.newFolder("ws-2").path)
        // 用另一种写法给同一个目录（安卓上 /data/user/0 和 /data/data 是同一处）：按真实路径比，要对得上。
        val alias = "/var/" + project.canonicalPath.removePrefix("/private/var/")
        assertEquals(1, ProjectCaches.forProject(root, alias).size)
        assertEquals(names[0], ProjectCaches.forProject(root, alias).single().dir.name)
        assertTrue(ProjectCaches.forProject(root, "/p/没有缓存的项目").isEmpty())
    }

    @Test
    fun `data user zero and data data aliases normalize to the same project hash and marker`() {
        val root = temporary.newFolder("projects")
        val userPath = "/data/user/0/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-cmake176-main"
        val dataPath = "/data/data/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-cmake176-main"
        assertEquals("/data/data", ProjectCaches.normalizeProjectPath("/data/user/0"))
        assertEquals(dataPath, ProjectCaches.normalizeProjectPath(userPath))
        assertEquals(dataPath, ProjectCaches.normalizeProjectPath(dataPath))
        assertEquals("/data/user/01/x", ProjectCaches.normalizeProjectPath("/data/user/01/x"))
        bucket(root, names[0], userPath)
        bucket(root, names[1], dataPath)
        val entries = ProjectCaches.forProject(root, dataPath)
        assertEquals(listOf(names[0], names[1]).sorted(), entries.map { it.dir.name }.sorted())
        assertEquals(entries.size, ProjectCaches.forProject(root, userPath).size)
    }

    @Test
    fun `caches whose project is gone are orphans, and the default bucket is not`() {
        val root = temporary.newFolder("projects")
        val living = temporary.newFolder("ws-1")
        val gone = temporary.newFolder("ws-gone")
        bucket(root, names[0], living.path)
        bucket(root, names[1], gone.path)
        bucket(root, ProjectCaches.DEFAULT, null)
        assertEquals(0, ProjectCaches.orphans(root, listOf(living.path, gone.path)).size)
        // 项目路径还记着、但那个目录已经不在了。
        assertTrue(gone.deleteRecursively())
        val orphans = ProjectCaches.orphans(root, listOf(living.path))
        assertEquals(listOf(names[1]), orphans.map { it.dir.name })
        // 一个项目都不在的时候，两份缓存都算无主的（排序后比，不依赖目录遍历顺序）。
        assertEquals(listOf(names[0], names[1]).sorted(), ProjectCaches.orphans(root, emptyList()).map { it.dir.name }.sorted())
    }

    @Test
    fun `cleaning removes everything inside, even read-only files, and keeps the bucket`() {
        val root = temporary.newFolder("projects")
        val dir = bucket(root, names[0], "/p/甲", "go/pkg/mod/x/a.go" to "a".toByteArray(), "go/build/b" to "bb".toByteArray())
        // Go 默认把下载来的依赖（文件）设成只读；目录本身是可写的（真实机器上就是这样，所以这里也只冻文件）。
        dir.walkTopDown().filter { it.isFile && it.name != "project" }.forEach { it.setWritable(false) }
        val entry = ProjectCaches.forProject(root, "/p/甲").single()
        val size = ProjectCaches.size(entry)
        // 只算缓存本身：两个数据文件 3 字节（记项目路径的 project 文件不算）。
        assertEquals(3L, size)
        assertEquals(size, ProjectCaches.clean(entry))
        assertTrue(dir.isDirectory)
        assertEquals(listOf("project"), dir.list()!!.toList())
        // 再清一次：里面已经空了，不报错也不多算。
        assertEquals(0L, ProjectCaches.clean(entry))
    }

    @Test
    fun `cleaning removes a symlink itself and never touches its target`() {
        val root = temporary.newFolder("projects")
        val outside = temporary.newFolder("outside")
        File(outside, "keep.txt").writeText("留")
        val dir = bucket(root, names[0], "/p/甲")
        File(dir, "go").mkdirs()
        val link = File(dir, "go/cache")
        Files.createSymbolicLink(link.toPath(), outside.toPath())

        val entry = ProjectCaches.forProject(root, "/p/甲").single()
        assertEquals(0L, ProjectCaches.size(entry))
        assertEquals(0L, ProjectCaches.clean(entry))
        assertTrue(!link.exists())
        assertEquals("留", File(outside, "keep.txt").readText())
    }

    @Test
    fun `a symlinked bucket is not treated as ours`() {
        val root = temporary.newFolder("projects")
        val real = bucket(root, names[0], "/p/甲")
        Files.createSymbolicLink(File(root, names[1]).toPath(), real.toPath())
        assertEquals(listOf(names[0]), ProjectCaches.all(root).map { it.dir.name })
    }

    @Test
    fun `a symlinked cache root is never scanned or cleaned`() {
        val realRoot = temporary.newFolder("real-projects")
        val real = bucket(realRoot, names[0], "/p/甲", "go/a" to "a".toByteArray())
        val rootLink = File(temporary.root, "projects-link")
        Files.createSymbolicLink(rootLink.toPath(), realRoot.toPath())
        assertTrue(ProjectCaches.all(rootLink).isEmpty())
        assertEquals(0L, ProjectCaches.clean(ProjectCaches.Entry(File(rootLink, names[0]), "/p/甲")))
        assertEquals("a", File(real, "go/a").readText())
    }

    @Test
    fun `a project marker that is a symlink is not followed`() {
        val root = temporary.newFolder("projects")
        val realProject = temporary.newFolder("ws-1")
        val dir = bucket(root, names[0], null, "go/a" to "a".toByteArray())
        val marker = File(dir, "project")
        Files.createSymbolicLink(marker.toPath(), File(realProject, "outside-marker").apply { writeText(realProject.path) }.toPath())
        val entry = ProjectCaches.all(root).single()
        assertEquals(null, entry.project)
        assertTrue(ProjectCaches.forProject(root, realProject.path).isEmpty())
    }

    @Test
    fun `an unused bucket has no size`() {
        assertEquals(0L, ProjectCaches.size(ProjectCaches.Entry(File(temporary.root, "还没有"), null)))
        assertEquals(0L, ProjectCaches.clean(ProjectCaches.Entry(File(temporary.root, "还没有"), null)))
    }

    @Test
    fun `cmake fetchcontent and cpm caches inside a project bucket are counted and cleaned with the bucket`() {
        // CMake 的依赖根在同一个项目桶下的 cmake/{fetchcontent,cpm}（由 zcode-project-env 准备，1.7.6）；
        // 「设置 → 项目管理」按桶整体统计和清理，清理后 project 标记要留着。
        val root = temporary.newFolder("projects")
        val dir = bucket(
            root,
            names[0],
            "/p/cmake-project",
            "cmake/fetchcontent/dep/source.tar.gz" to "source".toByteArray(),
            "cmake/cpm/lib/include.h" to "header".toByteArray(),
        )
        val entry = ProjectCaches.forProject(root, "/p/cmake-project").single()
        assertEquals("source".length + "header".length.toLong(), ProjectCaches.size(entry))
        assertEquals(ProjectCaches.size(entry), ProjectCaches.clean(entry))
        assertEquals(listOf("project"), dir.list()!!.toList())
        assertEquals("/p/cmake-project", File(dir, "project").readText())
    }

    // ── P0-4 审查补测反例 ──────────────────────────────────────────────

    @Test
    fun `top level regular files in a bucket are counted and cleaned for real bytes`() {
        val root = temporary.newFolder("projects")
        val dir = bucket(root, names[0], "/p/顶层文件", "顶层缓存.bin" to ByteArray(37), "go/inner" to ByteArray(20))
        val entry = ProjectCaches.Entry(dir, "/p/顶层文件")
        // 37 字节顶层普通文件 + 20 字节嵌套文件；project 标记（长度约 9 字节）不计入且保留。
        assertEquals(57L, ProjectCaches.size(entry))
        assertEquals(37L to 1, directorySize(File(dir, "顶层缓存.bin")))
        assertEquals(57L, ProjectCaches.clean(entry))
        assertEquals(listOf("project"), dir.list()!!.toList())
        assertEquals(0L, ProjectCaches.size(entry))
    }

    @Test
    fun `partial failure exposes failed flag even when zero bytes were freed`() {
        val root = temporary.newFolder("projects")
        val dir = bucket(root, names[0], "/p/全失败", "stuck.bin" to ByteArray(50))
        val entry = ProjectCaches.Entry(dir, "/p/全失败")
        val report = ProjectCaches.cleanReportWithHook(entry, failOn = { it.fileName.toString() == "stuck.bin" })
        assertEquals(0L, report.freedBytes)
        assertTrue("零释放但删除失败时 failed 必须为 true，UI 不能据此显示没有可清理的东西", report.failed)
        assertTrue(File(dir, "stuck.bin").isFile)
        assertTrue(File(dir, "project").isFile)
        // 兼容 Long 的 clean 不注入失败：下一次正常清理会把上次残留的 stuck.bin 真正删掉并返回真实 50 字节。
        assertEquals(50L, ProjectCaches.clean(entry))
    }

    @Test
    fun `data user zero and data data aliases match with trailing slashes in both directions`() {
        val root = temporary.newFolder("projects")
        val userWithSlash = "/data/user/0/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-alias2/"
        val dataPlain = "/data/data/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-alias2"
        bucket(root, names[0], userWithSlash)
        bucket(root, names[1], dataPlain)
        assertEquals(2, ProjectCaches.forProject(root, dataPlain).size)
        assertEquals(2, ProjectCaches.forProject(root, userWithSlash).size)
        assertEquals(2, ProjectCaches.forProject(root, "/data/user/0/com.tangzhuo.zcode.android/files/home/.zcode/workspace/ws-alias2").size)
        assertEquals(2, ProjectCaches.forProject(root, "$dataPlain/").size)
    }
}
