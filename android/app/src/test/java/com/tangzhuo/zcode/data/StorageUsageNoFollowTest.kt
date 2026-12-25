package com.tangzhuo.zcode.data

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.io.IOException
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.PosixFilePermission

/**
 * P0-4 原型验证测试：共享迭代式 NOFOLLOW 删除 + WorkspaceDependencies / ProjectCaches 各自外层策略。
 *
 * 安全约束：所有目录、哨兵和软链目标都只在本测试 TemporaryFolder 的一次性沙箱内创建；
 * 唯一传真实 `/` 的用例只走修后的「第一时间拒绝」路径，并用注入钩子断言没有任何删除尝试触及 `/`。
 */
class StorageUsageNoFollowTest {
    @get:Rule
    val temp = TemporaryFolder()

    @After
    fun restoreSandboxPermissions() {
        val root = temp.root.toPath()
        if (!Files.exists(root, LinkOption.NOFOLLOW_LINKS)) return
        Files.walkFileTree(root, object : SimpleFileVisitor<Path>() {
            override fun preVisitDirectory(dir: Path, attrs: BasicFileAttributes): FileVisitResult {
                if (!Files.isSymbolicLink(dir)) {
                    dir.toFile().setReadable(true, true)
                    dir.toFile().setWritable(true, true)
                    dir.toFile().setExecutable(true, true)
                }
                return FileVisitResult.CONTINUE
            }

            override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
                if (!attrs.isSymbolicLink) {
                    file.toFile().setWritable(true, true)
                }
                return FileVisitResult.CONTINUE
            }
        })
    }

    private fun write(dir: File, relative: String, bytes: Int): File {
        val target = File(dir, relative)
        target.parentFile?.mkdirs()
        target.writeBytes(ByteArray(bytes) { 7 })
        return target
    }

    private fun link(link: File, target: File) {
        link.parentFile?.mkdirs()
        Files.createSymbolicLink(link.toPath(), target.toPath())
    }

    private fun existsNoFollow(file: File): Boolean = Files.exists(file.toPath(), LinkOption.NOFOLLOW_LINKS)
    private fun isLink(file: File): Boolean = Files.isSymbolicLink(file.toPath())

    @Test
    fun `dependency name list and AppDocuments protection are unchanged`() {
        assertEquals(listOf("node_modules", ".pnpm-store", ".venv", "Pods", ".cxx"), WorkspaceDependencies.NAMES)
        assertEquals(AppDocProtection.Dependency, protectionOf("node_modules/a"))
        assertEquals(AppDocProtection.Dependency, protectionOf("packages/app/.cxx/CMakeCache.txt"))
        assertNull(protectionOf("docs/node_modules.md"))
        assertNull(protectionOf("src/main.kt"))
    }

    @Test
    fun `old code reproduction static inner symlink only unlinks link and keeps sentinel`() {
        val workspace = File(temp.root, "workspace").apply { mkdirs() }
        val dependencies = File(workspace, "node_modules").apply { mkdirs() }
        val outside = File(temp.root, "outside-sentinel").apply { mkdirs() }
        val sentinel = File(outside, "keep.txt").apply { writeText("P04_SYNTHETIC_SENTINEL") }
        val nested = File(outside, "nested/data.bin").apply {
            parentFile!!.mkdirs()
            writeBytes(byteArrayOf(1, 2, 3, 4))
        }
        val linkFile = File(dependencies, "local-package")
        link(linkFile, outside)

        // 与 01-旧代码复现.md 相同的纯软链结构：旧代码删掉了目标文件却返回 0；修后目标必须完好、链接本身被 unlink。
        val freedOnlyLink = WorkspaceDependencies.clean(workspace)
        println(
            "P04_NEW_ONLY_LINK sentinelExists=${sentinel.exists()} nestedExists=${nested.exists()} " +
                "outsideDirExists=${outside.exists()} linkPresent=${existsNoFollow(linkFile)} freed=$freedOnlyLink",
        )
        assertEquals(0L, freedOnlyLink)
        assertTrue(sentinel.isFile)
        assertTrue(nested.isFile)
        assertTrue(outside.isDirectory)
        assertEquals("P04_SYNTHETIC_SENTINEL", sentinel.readText())
        assertFalse("内层软链本身应被 unlink", existsNoFollow(linkFile))
        assertFalse("依赖根目录应被删除", existsNoFollow(dependencies))
        assertTrue(workspace.isDirectory)

        // 有真实普通文件时：freed 只等于实际删掉的普通文件字节（不计链接目标，也不漏算真实文件）。
        val ws2 = File(temp.root, "workspace2").apply { mkdirs() }
        write(ws2, "node_modules/pkg/index.js", 128)
        val innerLink = File(ws2, "node_modules/local-package")
        link(innerLink, outside)
        assertEquals(128L to 1, WorkspaceDependencies.size(ws2))
        assertEquals(128L, WorkspaceDependencies.clean(ws2))
        assertFalse(existsNoFollow(innerLink))
        assertFalse(isLink(innerLink))
        assertFalse(existsNoFollow(File(ws2, "node_modules")))
        assertTrue(sentinel.isFile)
        assertTrue(nested.isFile)
    }

    @Test
    fun `monorepo relative symlinks never delete workspace sources or external targets`() {
        val workspace = File(temp.root, "monorepo").apply { mkdirs() }
        val sharedSource = write(workspace, "packages/shared-lib/src/index.ts", 200)
        val appSource = write(workspace, "packages/app/src/main.ts", 50)
        val outside = File(temp.root, "outside-monorepo").apply { mkdirs() }
        val outsideSentinel = write(outside, "keep.txt", 400)

        // pnpm 风格 .pnpm 目录 + 相对软链（链接目标全部在沙箱内）。
        write(workspace, "packages/app/node_modules/.pnpm/react@18.0.0/node_modules/react/index.js", 300)
        val reactLink = File(workspace, "packages/app/node_modules/react")
        Files.createSymbolicLink(reactLink.toPath(), Path.of(".pnpm/react@18.0.0/node_modules/react"))
        assertEquals(File(workspace, "packages/app/node_modules/.pnpm/react@18.0.0/node_modules/react").canonicalFile, reactLink.canonicalFile)

        val sharedRelLink = File(workspace, "packages/app/node_modules/shared-lib")
        Files.createSymbolicLink(sharedRelLink.toPath(), Path.of("../../shared-lib"))
        assertEquals(sharedSource.parentFile!!.parentFile!!.canonicalFile, sharedRelLink.canonicalFile)

        val outsideRelLink = File(workspace, "packages/app/node_modules/outside-pkg")
        Files.createSymbolicLink(outsideRelLink.toPath(), Path.of("../../../../outside-monorepo"))
        assertEquals(outside.canonicalFile, outsideRelLink.canonicalFile)

        write(workspace, "node_modules/local.js", 70)
        Files.createSymbolicLink(File(workspace, "node_modules/app-link").toPath(), Path.of("packages/app/node_modules"))

        assertEquals(370L, WorkspaceDependencies.size(workspace).first)
        assertEquals(370L, WorkspaceDependencies.clean(workspace))

        assertFalse(existsNoFollow(File(workspace, "node_modules")))
        assertFalse(existsNoFollow(File(workspace, "packages/app/node_modules")))
        assertTrue(sharedSource.isFile)
        assertEquals(200L, sharedSource.length())
        assertTrue(appSource.isFile)
        assertTrue(outsideSentinel.isFile)
        assertEquals(400L, outsideSentinel.length())
    }

    @Test
    fun `symlink chains broken links and loops are unlinked without following`() {
        val workspace = File(temp.root, "ws-loops").apply { mkdirs() }
        val outside = File(temp.root, "outside-loops").apply { mkdirs() }
        val outsideFile = write(outside, "secret.txt", 60)
        val srcFile = write(workspace, "src/app.kt", 80)
        write(workspace, "node_modules/real.js", 10)

        val nm = File(workspace, "node_modules")
        // 链中链：l1 -> l2 -> l3 -> outside
        Files.createSymbolicLink(File(nm, "l1").toPath(), Path.of("l2"))
        Files.createSymbolicLink(File(nm, "l2").toPath(), Path.of("l3"))
        link(File(nm, "l3"), outside)
        // 链到工作区源码目录的链接
        Files.createSymbolicLink(File(nm, "to-src").toPath(), Path.of("../src"))
        // 断链：相对断链与指向沙箱内不存在路径的绝对断链
        Files.createSymbolicLink(File(nm, "broken-rel").toPath(), Path.of("missing-dir/nothing"))
        Files.createSymbolicLink(File(nm, "broken-abs").toPath(), File(temp.root, "never-created").toPath())
        // 自环与互环
        Files.createSymbolicLink(File(nm, "self-loop").toPath(), Path.of("self-loop"))
        Files.createSymbolicLink(File(nm, "loop-a").toPath(), Path.of("loop-b"))
        Files.createSymbolicLink(File(nm, "loop-b").toPath(), Path.of("loop-a"))
        // 指回祖先目录的环链
        write(workspace, "node_modules/sub/dir/f.txt", 25)
        link(File(nm, "sub/dir/back-to-node-modules"), nm)
        link(File(nm, "sub/back-out"), outside)

        // lstat 语义验证：断链、自环、互环都必须被 isSymlink 识别（旧 canonical 启发式在自环/互环上返回 false）。
        for (name in listOf("l1", "l2", "l3", "to-src", "broken-rel", "broken-abs", "self-loop", "loop-a", "loop-b")) {
            assertTrue("$name 应判为软链", isSymlink(File(nm, name)))
        }
        assertFalse(isSymlink(File(nm, "real.js")))
        assertFalse(isSymlink(File(nm, "sub")))
        assertFalse(isSymlink(File(workspace, "src/app.kt")))

        // size 与 clean 都只算真实普通文件（10 + 25 = 35 字节），不跟任何链接。
        assertEquals(35L to 2, WorkspaceDependencies.size(workspace))
        assertEquals(35L, WorkspaceDependencies.clean(workspace))

        assertFalse(existsNoFollow(nm))
        assertTrue(outsideFile.isFile)
        assertEquals(60L, outsideFile.length())
        assertTrue(srcFile.isFile)
        assertTrue(outside.isDirectory)
    }

    @Test
    fun `outermost symlinks are kept in place and never followed`() {
        val outside = File(temp.root, "outside-outer").apply { mkdirs() }
        val outsideFile = write(outside, "keep.bin", 50)

        // 1. 依赖根本身是软链：按现状保留不删。
        val ws1 = File(temp.root, "ws1").apply { mkdirs() }
        val nmLink = File(ws1, "node_modules")
        link(nmLink, outside)
        assertEquals(0L to 0, WorkspaceDependencies.size(ws1))
        assertEquals(0L, WorkspaceDependencies.clean(ws1))
        assertTrue(isLink(nmLink))
        assertTrue(outsideFile.isFile)
        assertEquals(50L, outsideFile.length())

        // 2. 工作区根本身是软链：按最外层软链保留处理，不跟进去清。
        val realWs = File(temp.root, "real-ws").apply { mkdirs() }
        write(realWs, "node_modules/pkg/index.js", 30)
        val wsLink = File(temp.root, "ws-link")
        link(wsLink, realWs)
        assertEquals(0L, WorkspaceDependencies.clean(wsLink))
        assertTrue(isLink(wsLink))
        assertTrue(File(realWs, "node_modules/pkg/index.js").isFile)

        // 3. 外层父目录 packages 是软链：不跟进去找依赖。
        val outsidePkgs = File(temp.root, "outside-packages").apply { mkdirs() }
        write(outsidePkgs, "node_modules/keep.js", 40)
        val ws3 = File(temp.root, "ws3").apply { mkdirs() }
        link(File(ws3, "packages"), outsidePkgs)
        assertEquals(0L, WorkspaceDependencies.clean(ws3))
        assertTrue(isLink(File(ws3, "packages")))
        assertTrue(File(outsidePkgs, "node_modules/keep.js").isFile)

        // 4. ProjectCaches 桶本身或父容器是软链：桶/链接保留。
        val projects = File(temp.root, "projects").apply { mkdirs() }
        val realBucket = File(projects, "0123456789abcdef").apply { mkdirs() }
        write(realBucket, "go/a", 3)
        val bucketLink = File(projects, "fedcba9876543210")
        link(bucketLink, realBucket)
        assertEquals(0L, ProjectCaches.clean(ProjectCaches.Entry(bucketLink, null)))
        assertTrue(isLink(bucketLink))

        val projectsLink = File(temp.root, "projects-link")
        link(projectsLink, projects)
        val viaLink = ProjectCaches.Entry(File(projectsLink, realBucket.name), null)
        assertEquals(0L, ProjectCaches.clean(viaLink))
        assertTrue(isLink(projectsLink))
        assertTrue(File(realBucket, "go/a").isFile)
    }

    @Test
    fun `all five dependency names are cleaned and similar names are untouched`() {
        val workspace = File(temp.root, "ws-five").apply { mkdirs() }
        val outside = File(temp.root, "outside-five").apply { mkdirs() }
        val sentinel = write(outside, "sentinel.txt", 500)
        val names = listOf("node_modules", ".pnpm-store", ".venv", "Pods", ".cxx")
        var expected = 0L
        names.forEachIndexed { index, name ->
            val size = (index + 1) * 11L
            expected += size
            val parent = if (index % 2 == 0) workspace else File(workspace, "packages/mod$index").apply { mkdirs() }
            write(parent, "$name/sub/data.bin", size.toInt())
            link(File(parent, "$name/ext-link"), outside)
        }
        // 名字相近但不是依赖的东西一个都不能动。
        write(workspace, "node_modules2/keep.js", 77)
        write(workspace, "my-node_modules/keep.js", 78)
        write(workspace, ".venv-backup/keep", 79)
        write(workspace, "docs/node_modules.md", 12)

        assertEquals(expected, WorkspaceDependencies.size(workspace).first)
        assertEquals(expected, WorkspaceDependencies.clean(workspace))

        for ((index, name) in names.withIndex()) {
            val parent = if (index % 2 == 0) workspace else File(workspace, "packages/mod$index")
            assertFalse("$name 应被删掉", existsNoFollow(File(parent, name)))
        }
        assertTrue(File(workspace, "node_modules2/keep.js").isFile)
        assertTrue(File(workspace, "my-node_modules/keep.js").isFile)
        assertTrue(File(workspace, ".venv-backup/keep").isFile)
        assertTrue(File(workspace, "docs/node_modules.md").isFile)
        assertEquals(500L, sentinel.length())
        assertTrue(sentinel.isFile)
    }

    @Test
    fun `filesystem root slash is refused before any traversal or deletion`() {
        val touched = mutableListOf<Path>()
        val hook: (Path) -> Boolean = { path ->
            touched.add(path)
            true
        }

        // 修后的拒绝路径：所有 root="/"（及归一化后等于 "/"）调用必须立即返回且不触发任何删除尝试。
        assertEquals(0L, WorkspaceDependencies.cleanWithHook(File("/"), hook))
        assertEquals(0L, WorkspaceDependencies.cleanWithHook(File("////"), hook))
        assertEquals(0L, WorkspaceDependencies.cleanWithHook(File("/tmp/.."), hook))
        assertEquals(0L, WorkspaceDependencies.clean(File("/")))

        assertEquals(0L, ProjectCaches.cleanWithHook(ProjectCaches.Entry(File("/"), null), hook))
        assertEquals(0L, ProjectCaches.cleanWithHook(ProjectCaches.Entry(File("/tmp/.."), null), hook))
        assertEquals(0L, ProjectCaches.clean(ProjectCaches.Entry(File("/"), null)))

        val primitiveResult = deleteTreeNoFollow(File("/"), hook)
        assertTrue(primitiveResult.failed)
        assertEquals(0L, primitiveResult.freedBytes)
        assertEquals(0, primitiveResult.deletedFiles)

        assertTrue("root=\"/\" 拒绝前不得有任何删除动作，实际触发 ${touched.size} 次", touched.isEmpty())
    }

    @Test
    fun `read only directories and files are cleaned without chmodding symlink targets`() {
        val outside = File(temp.root, "outside-ro").apply { mkdirs() }
        val targetFile = write(outside, "nested/sentinel.txt", 77)
        val realTargetDir = targetFile.parentFile!!
        assertTrue(realTargetDir.setWritable(false, false)) // 0555
        assertTrue(targetFile.setReadOnly()) // 0444
        val targetDirPermsBefore = Files.getPosixFilePermissions(realTargetDir.toPath(), LinkOption.NOFOLLOW_LINKS)
        val targetFilePermsBefore = Files.getPosixFilePermissions(targetFile.toPath(), LinkOption.NOFOLLOW_LINKS)
        assertFalse(targetDirPermsBefore.contains(PosixFilePermission.OWNER_WRITE))

        try {
            // ProjectCaches：Go mod cache 风格的只读目录 0555 + 只读文件 0444。
            val projects = File(temp.root, "projects").apply { mkdirs() }
            val bucket = File(projects, "0123456789abcdef").apply { mkdirs() }
            val marker = File(bucket, "project").apply { writeText("/p/go-project") }
            val modDir = File(bucket, "go/pkg/mod/example.com/m@v1.0.0").apply { mkdirs() }
            val roFile1 = File(modDir, "a.go").apply { writeBytes(ByteArray(100)); setReadOnly() }
            val subRo = File(modDir, "sub").apply { mkdirs() }
            val roFile2 = File(subRo, "b.go").apply { writeBytes(ByteArray(50)); setReadOnly() }
            assertTrue(subRo.setWritable(false, false)) // 0555
            assertTrue(modDir.setWritable(false, false)) // 0555
            link(File(bucket, "go/ext"), realTargetDir)

            val entry = ProjectCaches.Entry(bucket, "/p/go-project")
            val beforeSize = ProjectCaches.size(entry)
            assertEquals(150L, beforeSize)
            assertEquals(150L, ProjectCaches.clean(entry))
            assertTrue(bucket.isDirectory)
            assertTrue(marker.isFile)
            assertEquals("/p/go-project", marker.readText())
            assertEquals(listOf("project"), bucket.list()!!.toList())
            assertFalse(existsNoFollow(File(bucket, "go")))

            assertEquals(targetDirPermsBefore, Files.getPosixFilePermissions(realTargetDir.toPath(), LinkOption.NOFOLLOW_LINKS))
            assertEquals(targetFilePermsBefore, Files.getPosixFilePermissions(targetFile.toPath(), LinkOption.NOFOLLOW_LINKS))
            assertEquals(77L, targetFile.length())
            assertFalse(existsNoFollow(roFile1))
            assertFalse(existsNoFollow(roFile2))

            // WorkspaceDependencies 只读目录 + 指向只读目标目录的内层软链。
            val ws = File(temp.root, "ws-ro").apply { mkdirs() }
            val pkgDir = File(ws, "node_modules/pkg").apply { mkdirs() }
            val f1 = File(pkgDir, "x.bin").apply { writeBytes(ByteArray(64)); setReadOnly() }
            assertTrue(pkgDir.setWritable(false, false)) // 0555
            link(File(ws, "node_modules/to-ro-target"), realTargetDir)
            assertEquals(64L, WorkspaceDependencies.clean(ws))
            assertFalse(existsNoFollow(File(ws, "node_modules")))
            assertFalse(existsNoFollow(f1))
            assertEquals(targetDirPermsBefore, Files.getPosixFilePermissions(realTargetDir.toPath(), LinkOption.NOFOLLOW_LINKS))
            assertEquals(targetFilePermsBefore, Files.getPosixFilePermissions(targetFile.toPath(), LinkOption.NOFOLLOW_LINKS))
        } finally {
            // 即使断言失败也先恢复只读目录权限，方便 TemporaryFolder 回收（不碰任何软链目标以外的路径）。
            realTargetDir.setWritable(true, true)
        }
    }

    @Test
    fun `top level project marker is kept in ProjectCaches and primitive has no name filter`() {
        val projects = File(temp.root, "projects").apply { mkdirs() }
        val bucket = File(projects, "0123456789abcdef").apply { mkdirs() }
        val marker = File(bucket, "project").apply { writeText("/p/甲") }
        assertTrue(marker.setReadOnly()) // 0444：保留且原语绝不对它做 chmod
        write(bucket, "sub/project", 9) // 子目录里的同名文件是缓存内容，不在顶层保留名单内
        write(bucket, "sub/data.bin", 11)

        val entry = ProjectCaches.Entry(bucket, "/p/甲")
        // size 只排除桶顶层 project；这里只断言 clean 后 marker 原样、桶内顶层只剩 project。
        ProjectCaches.clean(entry)
        assertEquals(listOf("project"), bucket.list()!!.toList())
        assertEquals("/p/甲", marker.readText())
        assertFalse(
            Files.getPosixFilePermissions(marker.toPath(), LinkOption.NOFOLLOW_LINKS).contains(PosixFilePermission.OWNER_WRITE)
        )
        assertFalse(existsNoFollow(File(bucket, "sub")))

        // 共享原语本身不过滤 project 文件名：直接传名为 project 的普通文件也会正常删除并计字节。
        val standalone = write(temp.root, "standalone/project", 17)
        val result = deleteTreeNoFollow(standalone)
        assertFalse(result.failed)
        assertEquals(17L, result.freedBytes)
        assertEquals(1, result.deletedFiles)
        assertFalse(existsNoFollow(standalone))
    }

    @Test
    fun `directorySize on root symlink and ProjectCaches top level symlink size are zero`() {
        val outside = File(temp.root, "outside-size").apply { mkdirs() }
        write(outside, "a.bin", 100)
        write(outside, "sub/b.bin", 50)

        val rootLink = File(temp.root, "root-size-link")
        link(rootLink, outside)
        assertEquals(0L to 0, directorySize(rootLink))
        assertEquals(150L to 2, directorySize(outside)) // 真实目录正常统计不受影响

        val projects = File(temp.root, "projects-size").apply { mkdirs() }
        val bucket = File(projects, "0123456789abcdef").apply { mkdirs() }
        write(bucket, "real-sub/keep.bin", 7)
        link(File(bucket, "go"), outside) // 桶顶层直接放指向目录的软链：size 也不能顺着根软链统计

        val entry = ProjectCaches.Entry(bucket, null)
        assertEquals(7L, ProjectCaches.size(entry))
        assertEquals(7L, ProjectCaches.clean(entry))
        assertFalse(existsNoFollow(File(bucket, "go"))) // 桶内这一层软链按 ProjectCaches 现有行为删除链接
        assertEquals(0L, ProjectCaches.size(entry))
        assertEquals(0, bucket.list()!!.size)
        assertTrue(File(outside, "a.bin").isFile)
        assertTrue(File(outside, "sub/b.bin").isFile)
    }

    @Test
    fun `normal directory cleanup removes dependency trees and keeps workspace intact`() {
        val workspace = File(temp.root, "normal-ws").apply { mkdirs() }
        write(workspace, "node_modules/a/b/c.bin", 30)
        write(workspace, "node_modules/empty-dir-placeholder.txt", 5)
        write(workspace, ".git/objects/keep", 100)
        write(workspace, ".zcode/config.json", 60)
        write(workspace, "src/main.kt", 40)
        write(workspace, "README.md", 8)

        assertEquals(35L, WorkspaceDependencies.clean(workspace))
        assertFalse(existsNoFollow(File(workspace, "node_modules")))
        assertTrue(File(workspace, ".git/objects/keep").isFile)
        assertTrue(File(workspace, ".zcode/config.json").isFile)
        assertTrue(File(workspace, "src/main.kt").isFile)
        assertTrue(File(workspace, "README.md").isFile)
        assertEquals(0L, WorkspaceDependencies.clean(workspace)) // 幂等
    }

    @Test
    fun `controlled partial failure reports only actual deleted bytes`() {
        val outside = File(temp.root, "outside-partial").apply { mkdirs() }
        val outsideFile = write(outside, "keep.txt", 500)

        // WorkspaceDependencies：部分普通文件删除失败，且依赖根目录因此无法 rmdir。
        val ws = File(temp.root, "ws-partial").apply { mkdirs() }
        write(ws, "node_modules/a/ok.bin", 100)
        write(ws, "node_modules/a/sub/more.bin", 50)
        val stuck = write(ws, "node_modules/b/stuck.bin", 250)
        link(File(ws, "node_modules/link-out"), outside)
        assertEquals(400L, WorkspaceDependencies.size(ws).first)

        val freed = WorkspaceDependencies.cleanWithHook(ws) { path -> path.fileName.toString() == "stuck.bin" }
        assertEquals("只能把实际删掉的 100+50 字节算作 freed，失败残留的 250 字节不虚报", 150L, freed)
        assertFalse(existsNoFollow(File(ws, "node_modules/a/ok.bin")))
        assertFalse(existsNoFollow(File(ws, "node_modules/a/sub/more.bin")))
        assertTrue(stuck.isFile)
        assertEquals(250L, stuck.length())
        assertTrue(existsNoFollow(File(ws, "node_modules")))
        assertEquals(500L, outsideFile.length())
        assertEquals(250L, WorkspaceDependencies.size(ws).first) // 剩余统计与真实磁盘一致

        // 底层原语注入目录 rmdir 失败：子项普通文件确已删除的仍如实计入，失败标记为 true。
        val treeDir = File(temp.root, "rmdir-fail").apply { mkdirs() }
        write(treeDir, "inner/f.bin", 33)
        val rmdirFailResult = deleteTreeNoFollow(treeDir) { path -> path.fileName.toString() == "rmdir-fail" }
        assertTrue(rmdirFailResult.failed)
        assertEquals(33L, rmdirFailResult.freedBytes)
        assertEquals(1, rmdirFailResult.deletedFiles)
        assertTrue(treeDir.isDirectory)
        assertEquals(0, treeDir.listFiles()!!.size)

        // ProjectCaches：受控注入单文件删除失败，before-after 与实际删除字节一致，project 保留。
        val projects = File(temp.root, "projects-partial").apply { mkdirs() }
        val bucket = File(projects, "0123456789abcdef").apply { mkdirs() }
        File(bucket, "project").writeText("/p/部分失败")
        write(bucket, "cache/ok.bin", 40)
        val cacheStuck = write(bucket, "cache/stuck.bin", 60)
        val cacheFreed = ProjectCaches.cleanWithHook(ProjectCaches.Entry(bucket, "/p/部分失败")) {
            it.fileName.toString() == "stuck.bin"
        }
        assertEquals(40L, cacheFreed)
        assertTrue(File(bucket, "project").isFile)
        assertTrue(cacheStuck.isFile)
        assertFalse(existsNoFollow(File(bucket, "cache/ok.bin")))
        assertEquals(60L, ProjectCaches.size(ProjectCaches.Entry(bucket, "/p/部分失败")))
    }

    @Test
    fun `deep directory tree is deleted iteratively without stack overflow`() {
        val probeRoot = File(temp.root, "deep-root").apply { mkdirs() }
        val baseLen = File(probeRoot, "node_modules").absolutePath.length
        val maxByPathLimit = (860 - baseLen) / 2
        val depth = maxByPathLimit.coerceIn(120, 380)
        val nm = File(probeRoot, "node_modules").apply { mkdirs() }
        var current = nm
        repeat(depth) {
            current = File(current, "a").apply { mkdirs() }
        }
        write(current, "leaf.bin", 7)
        write(nm, "top.bin", 5)

        // 直接在依赖树上清：深度数百层（受 macOS PATH_MAX 限制的单字符目录链），迭代栈无递归爆栈风险。
        assertEquals(12L, WorkspaceDependencies.clean(probeRoot))
        assertFalse(existsNoFollow(nm))
    }

    @Test
    fun `paths replaced by symlinks before primitive run never expose targets`() {
        val outside = File(temp.root, "outside-swap").apply { mkdirs() }
        val sentinel = write(outside, "keep.txt", 88)
        val targetHolder = File(temp.root, "target-holder").apply { mkdirs() }
        val realSub = File(targetHolder, "victim").apply { mkdirs() }
        write(realSub, "inner.txt", 12)

        // 目录在交给原语前已被替换成指向沙箱内另一目录的软链：原语 lstat 只 unlink 链接，绝不进入新目标。
        assertTrue(File(realSub, "inner.txt").delete())
        assertTrue(realSub.delete())
        link(realSub, outside)
        val result = deleteTreeNoFollow(realSub)
        assertFalse(result.failed)
        assertEquals(0L, result.freedBytes) // 软链不算普通文件字节
        assertFalse(existsNoFollow(realSub))
        assertTrue(sentinel.isFile)
        assertEquals(88L, sentinel.length())

        // WorkspaceDependencies 外层在删除前发现依赖根变成软链时：按「最外层软链保留」策略跳过，链接和目标都不动。
        val ws = File(temp.root, "ws-swap").apply { mkdirs() }
        val nm = File(ws, "node_modules").apply { mkdirs() }
        write(ws, "node_modules/a.bin", 10)
        // dependencyDirs 扫描后才换链无法从单线程确定性注入到扫描与循环之间，因此这里验证「扫描前就是软链依赖根」恒保留，
        // 以及 clean 外层对软链依赖根直接跳过的策略。
        assertTrue(File(ws, "node_modules/a.bin").delete())
        assertTrue(nm.delete())
        link(nm, outside)
        assertEquals(0L, WorkspaceDependencies.clean(ws))
        assertTrue(isLink(nm))
        assertTrue(sentinel.isFile)
    }

    @Test
    fun `isSymlink fails closed on NUL invalid overlong and missing paths`() {
        val regular = write(temp.root, "safe-dir/ok.bin", 3)
        val realDir = File(temp.root, "safe-dir")
        assertFalse(isSymlink(regular))
        assertFalse(isSymlink(realDir))

        // NUL 字节：toPath() 抛 InvalidPathException，必须失败关闭返回 true，不能 runCatching 吞成 false。
        val nulFile = File(temp.root, "bad\u0000name")
        assertTrue("NUL 路径 isSymlink 必须失败关闭为 true", isSymlink(nulFile))

        // 超长单段路径：lstat 抛 ENAMETOOLONG（IOException），必须失败关闭 true。
        val tooLong = File(temp.root, "a".repeat(5000))
        assertTrue("ENAMETOOLONG 路径 isSymlink 必须失败关闭为 true", isSymlink(tooLong))

        // 不存在的路径同样失败关闭 true（绝不当作普通真实目录去展开/chmod），真实文件/目录仍为 false。
        assertTrue(isSymlink(File(temp.root, "never-existed")))

        // 下游接口对非法路径也不能抛异常或误删：全部按 0/失败关闭处理，沙箱内真实文件不受影响。
        assertEquals(0L to 0, directorySize(nulFile))
        assertEquals(0L, WorkspaceDependencies.clean(nulFile))
        assertEquals(0L, ProjectCaches.clean(ProjectCaches.Entry(nulFile, null)))
        val primitiveNul = deleteTreeNoFollow(nulFile)
        assertTrue(primitiveNul.failed)
        assertEquals(0L, primitiveNul.freedBytes)
        assertTrue(regular.isFile && regular.length() == 3L)
    }

    @Test
    fun `parentStillMatches returns false on parent disappearance and IO error`() {
        // 1. 父目录消失：确认抛出的确实是 NoSuchFileException，且 helper 不外抛、返回 false。
        val missingParent = File(temp.root, "missing-parent")
        val e1 = try {
            Files.readAttributes(missingParent.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
            null
        } catch (e: NoSuchFileException) {
            e
        }
        assertTrue(e1 != null)
        assertFalse(parentStillMatches(missingParent.toPath(), null))

        // 2. 父目录 lstat 发生非 ENOENT 的 IO 错误（祖先自环导致 ELOOP）：前置确认是 IOException 且不是 NoSuchFileException。
        val loop = File(temp.root, "loop-parent")
        Files.createSymbolicLink(loop.toPath(), Path.of(loop.name))
        val childUnderLoop = File(loop, "child").toPath()
        var loopErr: IOException? = null
        try {
            Files.readAttributes(childUnderLoop, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        } catch (e: IOException) {
            loopErr = e
        }
        assertTrue("前置：环链祖先应产生 IOException", loopErr != null)
        assertFalse("前置：不应是 NoSuchFileException，而是 ELOOP 类 IO 错误", loopErr is NoSuchFileException)
        assertFalse("父目录 IO 错误必须返回 false", parentStillMatches(childUnderLoop.parent, null))

        // 3. 正常真实目录 + 匹配 fileKey 才 true；fileKey 不符或父目录变成软链都 false。
        val realDir = File(temp.root, "real-parent").apply { mkdirs() }
        val attrs = Files.readAttributes(realDir.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        assertTrue(parentStillMatches(realDir.toPath(), attrs.fileKey()))
        assertFalse(parentStillMatches(realDir.toPath(), "wrong-key"))
        assertTrue(parentStillMatches(null, null)) // 根 frame 无父路径（由外层自行校验根）
    }

    @Test
    fun `parent disappearing mid traversal marks failed instead of benign NoSuchFile`() {
        val parentDir = File(temp.root, "parent-to-vanish").apply { mkdirs() }
        write(parentDir, "first.bin", 20)
        write(parentDir, "second.bin", 30)
        val parentPath = parentDir.toPath()
        var injected = false

        // 在第一个子项走完「父目录复核 + lstat + 删除前复核」、刚进入 removePath 的 failOn 时（单线程确定性时序）：
        // 删掉该子项和它的父目录。这样 removePath 随后 unlink 该子项得到 NoSuchFileException -> GONE（不置 failed），
        // 原语自身也没有任何 delete 失败；结果 failed 只能来自「后续子项的父目录消失复核」这一项。
        val result = deleteTreeNoFollow(parentDir) { path ->
            if (!injected && path.parent == parentPath) {
                injected = true
                Files.delete(path)
                // 测试里 parentDir 只有两个普通文件子项；把其余子项一并删掉，父目录才能 unlink 成功
                for (other in parentDir.listFiles().orEmpty()) {
                    if (other.toPath() != path) Files.delete(other.toPath())
                }
                Files.delete(parentPath)
            }
            false
        }

        assertTrue(injected)
        assertFalse(existsNoFollow(parentDir))
        assertEquals(0L, result.freedBytes)
        assertEquals(0, result.deletedFiles)
        assertTrue(
            "父目录遍历中途消失必须记 failed=true，不能被外层 NoSuchFileException 当正常消失忽略",
            result.failed,
        )
    }

    @Test
    fun `directory stream provider facts are recorded without extrapolating to Android`() {
        val dir = File(temp.root, "ds-probe").apply { mkdirs() }
        val path = dir.toPath()
        Files.newDirectoryStream(path).use { stream ->
            println("P04_DS_CLASS=${stream.javaClass.name} P04_DS_IS_SECURE=${stream is java.nio.file.SecureDirectoryStream}")
            assertTrue(stream is java.nio.file.DirectoryStream<*>)
        }
        // 共享底层原语迭代实现且不依赖 SecureDirectoryStream：正常清理空目录即验证。
        assertEquals(0L, WorkspaceDependencies.clean(File(temp.root, "empty-ws").apply { mkdirs() }))
    }

    // ── P0-4 审查补测反例：顶层普通文件、直接累加 freedBytes、failed 保留、chmod 前换链哨兵、fileKey=null、双路径别名 ──

    @Test
    fun `ProjectCaches cleanWithHook accumulates primitive freedBytes directly instead of before minus after`() {
        val projects = File(temp.root, "projects-direct-freed").apply { mkdirs() }
        val bucket = File(projects, "0123456789abcdef").apply { mkdirs() }
        File(bucket, "project").writeText("/p/direct-freed")
        write(bucket, "ok.bin", 30)
        val newborn = File(bucket, "newborn.bin")
        var created = false
        // before-after 反例：清理期间新建了 99 字节 newborn.bin（不属本次要删的原始清单），删完后桶里反而比原来大。
        // 旧 before-after 会算成 max(0, 30 - 99) = 0（把真删掉的 30 字节吞掉）；直接累加原语 freedBytes 必须精确返回 30。
        val freed = ProjectCaches.cleanWithHook(ProjectCaches.Entry(bucket, "/p/direct-freed")) { path ->
            if (!created && path.fileName.toString() == "ok.bin") {
                created = true
                newborn.writeBytes(ByteArray(99) { 1 })
            }
            false
        }
        assertTrue(created)
        assertEquals("直接累加实际删除字节：ok.bin 的 30 字节，不受同时新增的 newborn.bin 干扰", 30L, freed)
        assertFalse("ok.bin 应已删除", existsNoFollow(File(bucket, "ok.bin")))
        assertTrue(newborn.isFile && newborn.length() == 99L)
        assertTrue(File(bucket, "project").isFile)
        assertEquals(99L, ProjectCaches.size(ProjectCaches.Entry(bucket, "/p/direct-freed")))
    }

    @Test
    fun `top level regular file freed bytes are exact under partial failure`() {
        val projects = File(temp.root, "projects-top-partial").apply { mkdirs() }
        val bucket = File(projects, "fedcba9876543210").apply { mkdirs() }
        write(bucket, "top-ok.bin", 18)
        write(bucket, "top-stuck.bin", 44)
        write(bucket, "sub/ok2.bin", 12)
        val entry = ProjectCaches.Entry(bucket, null)
        assertEquals(74L, ProjectCaches.size(entry))
        val report = ProjectCaches.cleanReportWithHook(entry, { it.fileName.toString() == "top-stuck.bin" })
        assertTrue(report.failed)
        assertEquals(30L, report.freedBytes) // 18 + 12：顶层文件和子目录普通文件都按原语真实删除字节计入
        assertFalse(existsNoFollow(File(bucket, "top-ok.bin")))
        assertTrue(File(bucket, "top-stuck.bin").isFile)
        assertEquals(44L, ProjectCaches.size(entry)) // 剩余统计与磁盘真实一致（顶层普通文件也计入 size）
    }

    @Test
    fun `swap to symlink before chmod never touches symlink target permissions or contents`() {
        val outside = File(temp.root, "chmod-swap-sentinel").apply { mkdirs() }
        val sentinelFile = write(outside, "nested/keep.bin", 61)
        val nestedDir = sentinelFile.parentFile!!
        assertTrue(outside.setWritable(false, false)) // 0555 哨兵目录：绝不被补 owner w/x
        assertTrue(nestedDir.setWritable(false, false))
        val outsidePermsBefore = Files.getPosixFilePermissions(outside.toPath(), LinkOption.NOFOLLOW_LINKS)
        val nestedPermsBefore = Files.getPosixFilePermissions(nestedDir.toPath(), LinkOption.NOFOLLOW_LINKS)
        val sentinelPermsBefore = Files.getPosixFilePermissions(sentinelFile.toPath(), LinkOption.NOFOLLOW_LINKS)
        assertFalse(outsidePermsBefore.contains(PosixFilePermission.OWNER_WRITE))

        try {
            // 1. 直接调 ensureDirOwnerRwx 传软链：必须返回 false，目标权限纹丝不动。
            val directLink = File(temp.root, "direct-chmod-link")
            link(directLink, outside)
            assertFalse("ensureDirOwnerRwx 对软链必须失败关闭返回 false", ensureDirOwnerRwx(directLink.toPath()))
            assertEquals(outsidePermsBefore, Files.getPosixFilePermissions(outside.toPath(), LinkOption.NOFOLLOW_LINKS))
            // 真实只读目录（0555）补上 owner rwx 成功：
            val realRo = File(temp.root, "real-ro-dir").apply { mkdirs() }
            assertTrue(realRo.setWritable(false, false))
            assertTrue(ensureDirOwnerRwx(realRo.toPath()))
            assertTrue(Files.getPosixFilePermissions(realRo.toPath(), LinkOption.NOFOLLOW_LINKS).contains(PosixFilePermission.OWNER_WRITE))

            // 2. deleteTreeNoFollow 在 chmod 前换链钩子：目录被换成指向哨兵目录的软链，原语必须失败关闭、不进入也不 chmod 目标。
            val tree = File(temp.root, "swap-tree").apply { mkdirs() }
            val victim = File(tree, "victim-dir").apply { mkdirs() } // 空目录：钩子里可直接 rmdir 后换成软链
        val report = deleteTreeNoFollowWithChmodHook(tree, failOn = { false }, beforeDirChmod = { path ->
            if (path.fileName.toString() == "victim-dir") {
                Files.delete(path)
                Files.createSymbolicLink(path, outside.toPath())
            }
        })
            assertTrue("换链成软链后 chmod/身份复核失败必须记 failed=true", report.failed)
            assertEquals(0L, report.freedBytes)
            assertTrue("软链目标 keep.bin 内容未动", sentinelFile.isFile && sentinelFile.length() == 61L)
            assertEquals(61L, sentinelFile.length())
            assertEquals(outsidePermsBefore, Files.getPosixFilePermissions(outside.toPath(), LinkOption.NOFOLLOW_LINKS))
            assertEquals(nestedPermsBefore, Files.getPosixFilePermissions(nestedDir.toPath(), LinkOption.NOFOLLOW_LINKS))
            assertEquals(sentinelPermsBefore, Files.getPosixFilePermissions(sentinelFile.toPath(), LinkOption.NOFOLLOW_LINKS))

            // 3. 外层 ProjectCaches 在 chmod 前换链：failed 经外层保留，桶根仍在，目标安全。
            val projects = File(temp.root, "projects-swap").apply { mkdirs() }
            val bucket = File(projects, "0123456789abcdef").apply { mkdirs() }
            val pkg = File(bucket, "cache-pkg").apply { mkdirs() }
        val cReport = ProjectCaches.cleanReportWithHook(
            ProjectCaches.Entry(bucket, null),
            failOn = { false },
            beforeDirChmod = { path ->
                if (path.fileName.toString() == "cache-pkg") {
                    Files.delete(path)
                    Files.createSymbolicLink(path, outside.toPath())
                }
            },
        )
            assertTrue(cReport.failed)
            assertEquals(0L, cReport.freedBytes)
            assertTrue(sentinelFile.isFile)
            assertEquals(outsidePermsBefore, Files.getPosixFilePermissions(outside.toPath(), LinkOption.NOFOLLOW_LINKS))
            assertTrue(pkg.exists() || Files.isSymbolicLink(pkg.toPath())) // 外层安全状态可读
        } finally {
            outside.setWritable(true, true)
            nestedDir.setWritable(true, true)
        }
    }

    @Test
    fun `fileKey null never passes identity pinning checks`() {
        val realDir = File(temp.root, "filekey-null-dir").apply { mkdirs() }
        val realAttrs = Files.readAttributes(realDir.toPath(), BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        assertTrue("沙箱正常目录应能提供非 null fileKey（前置）", realAttrs.fileKey() != null)

        // 非 null 匹配才 true：null/null、null/key、key/null 全部 false。
        assertTrue(sameNonNullFileKey("inode-a", "inode-a"))
        assertFalse(sameNonNullFileKey(null, null))
        assertFalse(sameNonNullFileKey(null, "inode-a"))
        assertFalse(sameNonNullFileKey("inode-a", null))
        assertFalse(sameNonNullFileKey("inode-a", "inode-b"))

        // fileKey() 返回 null 的属性（例如不支持 fileKey 的 provider）：即使 expected 也是 null，isRealDir 也必须 false。
        val nullKeyAttrs = object : BasicFileAttributes {
            private val delegate = realAttrs
            override fun fileKey(): Any? = null
            override fun isDirectory(): Boolean = delegate.isDirectory
            override fun isOther(): Boolean = delegate.isOther
            override fun isRegularFile(): Boolean = delegate.isRegularFile
            override fun isSymbolicLink(): Boolean = delegate.isSymbolicLink
            override fun lastModifiedTime() = delegate.lastModifiedTime()
            override fun creationTime() = delegate.creationTime()
            override fun lastAccessTime() = delegate.lastAccessTime()
            override fun size(): Long = delegate.size()
        }
        assertFalse(isRealDir(nullKeyAttrs, nullKeyAttrs.fileKey()))
        assertFalse(isRealDir(realAttrs, null))
        assertFalse(isRealDir(nullKeyAttrs, realAttrs.fileKey()))
        assertTrue(isRealDir(realAttrs, realAttrs.fileKey()))

        // parentStillMatches：根（parentPath == null）允许 null key；非根父目录传 null expectedFileKey 一律 false（失败关闭）。
        assertTrue(parentStillMatches(null, null))
        assertFalse(parentStillMatches(realDir.toPath(), null))
        assertTrue(parentStillMatches(realDir.toPath(), realAttrs.fileKey()))
    }

    @Test
    fun `WorkspaceDependencies partial failure and aliases stay consistent`() {
        val ws = File(temp.root, "ws-partial-report").apply { mkdirs() }
        write(ws, "node_modules/ok.js", 25)
        write(ws, "node_modules/stuck.js", 75)
        val report = WorkspaceDependencies.cleanReportWithHook(ws, { it.fileName.toString() == "stuck.js" })
        assertTrue(report.failed)
        assertEquals(25L, report.freedBytes)
        assertTrue(File(ws, "node_modules/stuck.js").isFile)
        assertEquals(75L, WorkspaceDependencies.size(ws).first)

        // 桶根或依赖根传入 NUL / 非法路径：cleanReport 也失败关闭且不抛异常、不误报正常。
        val nulReport = ProjectCaches.cleanReport(ProjectCaches.Entry(File(temp.root, "bad\u0000bucket"), null))
        assertEquals(0L, nulReport.freedBytes)
        assertTrue(nulReport.failed)
        val wsNulReport = WorkspaceDependencies.cleanReport(File(temp.root, "bad\u0000ws"))
        assertEquals(0L, wsNulReport.freedBytes)
        assertTrue(wsNulReport.failed)
    }
}
