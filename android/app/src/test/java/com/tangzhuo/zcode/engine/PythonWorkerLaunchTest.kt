package com.tangzhuo.zcode.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * Android 侧 Python 启动适配的纯逻辑测试（不起真服务、不需要 Context）：
 * 覆盖普通 python_run 与内置调试 worker 的脚本/配置/日志分离、Intent role 白名单路由、
 * PythonHost 调试 worker 复用/新建/替换决策。
 */
class PythonWorkerLaunchTest {
    @Test
    fun `worker script config and log names never mix between normal and debug`() {
        assertEquals("python-worker.py", PythonHost.workerFileName(false))
        assertEquals("python-debug-worker.py", PythonHost.workerFileName(true))
        assertEquals("python.log", PythonHost.logFileName(false))
        assertEquals("python-debug.log", PythonHost.logFileName(true))
        assertEquals("python-config.json", PythonHost.configFileName(false))
        assertEquals("python-debug-config.json", PythonHost.configFileName(true))
        assertNotEquals(PythonHost.workerFileName(false), PythonHost.workerFileName(true))
        assertNotEquals(PythonHost.configFileName(false), PythonHost.configFileName(true))
        assertEquals(1_048_576L, PythonHost.MEMORY_LIMIT_KB)
    }

    @Test
    fun `intent port and role mapping routes only exact python-debug to debug worker`() {
        assertNull(PythonService.parseWorkerRequest(0, "tok", "python-debug", "k"))
        assertNull(PythonService.parseWorkerRequest(-1, "tok", "python-debug", "k"))

        val debug = PythonService.parseWorkerRequest(12345, "tok", "python-debug", "wave-1", "/ws/proj-a")!!
        assertEquals(12345, debug.port)
        assertEquals("tok", debug.token)
        assertEquals("python-debug", debug.role)
        assertEquals("wave-1", debug.requestKey)
        assertEquals("/ws/proj-a", debug.workspace)

        for (role in listOf(null, "python", "", "debug", "PYTHON-DEBUG", "root", "other")) {
            val req = PythonService.parseWorkerRequest(12345, "tok", role, null, "/forged/ws")!!
            assertEquals("role=$role", "python", req.role)
            assertEquals("", req.requestKey)
            assertEquals("", req.workspace)
        }

        // 控制字符或超长 requestKey、非法 workspace 丢弃，不进入宿主状态比较。
        assertEquals("", PythonService.parseWorkerRequest(1, "t", "python-debug", "a\tb", "/ws/a")!!.requestKey)
        assertEquals("", PythonService.parseWorkerRequest(1, "t", "python-debug", "k".repeat(129), "/ws/a")!!.requestKey)
        assertEquals("", PythonService.parseWorkerRequest(1, "t", "python-debug", "k", "relative/ws")!!.workspace)
        assertEquals("", PythonService.parseWorkerRequest(1, "t", "python-debug", "k", "/ws/a\nb")!!.workspace)
    }

    @Test
    fun `isValidWorkerLaunch requires dedicated token debug requestKey and workspace`() {
        assertTrue(PythonService.isValidWorkerLaunch(PythonWorkerRequest(12345, "worker-tok", "python", "")))
        assertTrue(PythonService.isValidWorkerLaunch(PythonWorkerRequest(12345, "dbg-tok", "python-debug", "req-key-1", "/ws/a")))
        assertFalse(PythonService.isValidWorkerLaunch(PythonWorkerRequest(0, "worker-tok", "python", "")))
        assertFalse(PythonService.isValidWorkerLaunch(PythonWorkerRequest(12345, "", "python", "")))
        assertFalse(PythonService.isValidWorkerLaunch(PythonWorkerRequest(12345, "dbg-tok", "python-debug", "", "/ws/a")))
        assertFalse(PythonService.isValidWorkerLaunch(PythonWorkerRequest(12345, "dbg-tok", "python-debug", "req-key-1", "")))
        assertFalse(PythonService.isValidWorkerLaunch(PythonWorkerRequest(12345, "dbg-tok", "python-debug", "req-key-1", "not-abs")))
        assertTrue(PythonService.isValidWorkerLaunch(PythonWorkerRequest(12345, "tok", "python", "ignored")))
        val dirty = PythonService.parseWorkerRequest(12345, "dbg-tok", "python-debug", "a\nb", "/ws/a")!!
        assertFalse(PythonService.isValidWorkerLaunch(dirty))
        val missingWs = PythonService.parseWorkerRequest(12345, "dbg-tok", "python-debug", "wave-1", null)!!
        assertFalse(PythonService.isValidWorkerLaunch(missingWs))
    }

    @Test
    fun `debug host start decision covers reuse fresh start bridge move and replacement`() {
        // 死进程：直接新起。
        assertEquals(PythonDebugStartAction.START, PythonHost.decideDebugStart(false, false, false, false))
        assertEquals(PythonDebugStartAction.START, PythonHost.decideDebugStart(false, true, true, true))

        // 活着且同一桥地址：同一波 start 去重复用；没有 requestKey 的旧式 start 也复用。
        assertEquals(PythonDebugStartAction.REUSE, PythonHost.decideDebugStart(true, true, true, true))
        assertEquals(PythonDebugStartAction.REUSE, PythonHost.decideDebugStart(true, true, false, false))

        // 活着但新一波 requestKey（前一会话 stop 后 restart / 上一个 worker 卡死未退）：替换旧进程，保证全新解释器。
        assertEquals(PythonDebugStartAction.REPLACE, PythonHost.decideDebugStart(true, true, false, true))

        // 桥端口/令牌变了（引擎重启）：替换旧 worker。
        assertEquals(PythonDebugStartAction.REPLACE, PythonHost.decideDebugStart(true, false, true, true))
        assertEquals(PythonDebugStartAction.REPLACE, PythonHost.decideDebugStart(true, false, false, false))

        // 即便 requestKey 相同，工作区不同也绝不复用解释器。
        assertEquals(PythonDebugStartAction.REPLACE, PythonHost.decideDebugStart(true, true, true, true, sameWorkspace = false))
    }

    @Test
    fun `debug bucket hash matches depsRoot algorithm and site roots or libs stay per bucket`() {
        // 已知向量：与 node crypto sha256(...).hex.slice(0,16) 对齐；/data/user/0 与 /data/data 同桶。
        assertEquals("bca6ba8e61b70e3a", PythonHost.projectBucketName("/data/data/com.tangzhuo.zcode/files/home/.zcode/workspace/proj-a"))
        assertEquals("bca6ba8e61b70e3a", PythonHost.projectBucketName("/data/user/0/com.tangzhuo.zcode/files/home/.zcode/workspace/proj-a"))
        assertNull(PythonHost.projectBucketName(""))
        assertNull(PythonHost.projectBucketName("relative/path"))
        assertNull(PythonHost.projectBucketName("/ws/a\nb"))

        val projects = java.io.File("/tmp/zc-test-home/.zcode/projects")
        assertEquals(listOf(projects.path), PythonHost.projectSiteRoots(projects, debug = false, bucket = "bca6ba8e61b70e3a"))
        val debugRootsA = PythonHost.projectSiteRoots(projects, debug = true, bucket = "bca6ba8e61b70e3a")
        val debugRootsB = PythonHost.projectSiteRoots(projects, debug = true, bucket = "edec9e1073df2cbf")
        assertEquals(listOf(java.io.File(projects, "bca6ba8e61b70e3a").path), debugRootsA)
        assertEquals(listOf(java.io.File(projects, "edec9e1073df2cbf").path), debugRootsB)
        assertNotEquals(debugRootsA, debugRootsB)
        assertFalse("调试 siteRoots 不能是包含其它桶的父目录", debugRootsA.any { it == projects.path })

        val home = java.io.File("/tmp/zc-test-home")
        val bucketA = "bca6ba8e61b70e3a"
        val bucketB = "edec9e1073df2cbf"
        val libsA1 = PythonHost.debugLibsDir(home, bucketA, "launch1")
        val libsA2 = PythonHost.debugLibsDir(home, bucketA, "launch2")
        val libsB1 = PythonHost.debugLibsDir(home, bucketB, "launch1")
        val tmpA1 = PythonHost.debugTmpDir(home, bucketA, "launch1")
        val tmpA2 = PythonHost.debugTmpDir(home, bucketA, "launch2")
        val tmpB1 = PythonHost.debugTmpDir(home, bucketB, "launch1")

        assertEquals(java.io.File(home, ".zcode/projects/$bucketA"), PythonHost.projectBucketDir(home, bucketA))
        assertNotEquals(libsA1, libsA2)
        assertNotEquals(libsA1, libsB1)
        assertNotEquals(tmpA1, tmpA2)
        assertNotEquals(tmpA1, tmpB1)
        assertNotEquals(tmpA1.parentFile, libsA1.parentFile) // 两个并列子目录（python-debug-tmp / python-debug-libs）不同
        for ((dir, bucket) in listOf(
            libsA1 to bucketA, libsA2 to bucketA, libsB1 to bucketB,
            tmpA1 to bucketA, tmpA2 to bucketA, tmpB1 to bucketB,
        )) {
            val expectedBucketDir = java.io.File(home, ".zcode/projects/$bucket")
            // 目录必须正好落在 <home>/.zcode/projects/<当前桶>/<python-debug-libs|python-debug-tmp>/<launchId>。
            assertEquals("目录必须位于当前项目桶的直属子目录下：${dir.path}", expectedBucketDir, dir.parentFile?.parentFile)
            assertTrue(dir.path.startsWith(expectedBucketDir.path + "/"))
            assertFalse("不得再出现在公共 ~/.zcode/python-libs-debug 下", dir.path.contains(".zcode/python-libs-debug"))
            assertFalse("不得覆盖全局 python-libs", dir.path == java.io.File(home, ".zcode/python-libs").path)
        }
        assertEquals("python-debug-libs", libsA1.parentFile.name)
        assertEquals("python-debug-tmp", tmpA1.parentFile.name)
        // 项目 B 的目录不在项目 A 桶路径之下，反之亦然（跨项目路径互不包含）。
        assertFalse(tmpB1.path.startsWith(PythonHost.projectBucketDir(home, bucketA).path + "/"))
        assertFalse(tmpA1.path.startsWith(PythonHost.projectBucketDir(home, bucketB).path + "/"))
    }

    @Test
    fun `debug cleanup never follows symlinks and leaves project so and source files byte identical`() {
        val base = java.nio.file.Files.createTempDirectory("zc-nofollow-clean").toFile()
        try {
            val home = java.io.File(base, "home")
            val bucketA = "0123456789abcdef"
            val bucketB = "fedcba9876543210"
            val projectBucketA = PythonHost.projectBucketDir(home, bucketA)
            val projectDeps = java.io.File(projectBucketA, "deps/py-data/site-packages/chaquopy/lib").apply { mkdirs() }
            val pkgSrcDir = java.io.File(projectBucketA, "deps/py-data/site-packages/sample_pkg").apply { mkdirs() }
            val wsDir = java.io.File(home, ".zcode/workspace/proj-a").apply { mkdirs() }
            val otherBucketDir = PythonHost.projectBucketDir(home, bucketB).apply { mkdirs() }

            val libFile = java.io.File(projectDeps, "libreal.so").apply { writeBytes(byteArrayOf(1, 2, 3, 4, 5, 6)) }
            val subDir = java.io.File(projectDeps, "sub").apply { mkdirs() }
            val subFile = java.io.File(subDir, "keep.bin").apply { writeText("important-project-data", Charsets.UTF_8) }
            val pkgSource = java.io.File(pkgSrcDir, "__init__.py").apply { writeText("VERSION = 'keep-source-1'\n", Charsets.UTF_8) }
            val wsSource = java.io.File(wsDir, "main.py").apply { writeText("print('workspace-source')\n", Charsets.UTF_8) }
            val otherBucketFile = java.io.File(otherBucketDir, "other.txt").apply { writeText("other-bucket", Charsets.UTF_8) }

            val beforeLib = libFile.readBytes()
            val beforeSub = subFile.readBytes()
            val beforePkgSrc = pkgSource.readBytes()
            val beforeWsSrc = wsSource.readBytes()

            // launchA 的 libs 与 tmp 目录（都在项目 A 桶内）；另建同桶 launchB 与 B 桶目录验证只删本 launch。
            val libsDir = PythonHost.debugLibsDir(home, bucketA, "launchA").apply { mkdirs() }
            val tmpDir = PythonHost.debugTmpDir(home, bucketA, "launchA").apply { mkdirs() }
            val keepLibsB = PythonHost.debugLibsDir(home, bucketA, "launchB").apply { mkdirs() }
            val keepTmpB = PythonHost.debugTmpDir(home, bucketA, "launchB").apply { mkdirs() }
            val keepTmpSibling = java.io.File(keepTmpB, "sibling.txt").apply { writeText("do-not-delete") }

            // libs 里的软链：指向项目 .so、目录软链伪装成 .so、嵌套逃逸软链、断链。
            java.nio.file.Files.createSymbolicLink(java.io.File(libsDir, "libreal.so").toPath(), libFile.toPath())
            java.nio.file.Files.createSymbolicLink(java.io.File(libsDir, "dir-as-so.so").toPath(), subDir.toPath())
            java.nio.file.Files.createSymbolicLink(java.io.File(libsDir, "broken.so").toPath(), java.io.File(projectDeps, "not-exists").toPath())

            // tmp 里模拟目标代码留下的临时文件 + 指向项目 .so / 项目源码 / 工作区源码目录的软链。
            java.io.File(tmpDir, "scratch.out").writeText("temp-output")
            val tmpSub = java.io.File(tmpDir, "work").apply { mkdirs() }
            java.nio.file.Files.createSymbolicLink(java.io.File(tmpSub, "link-lib.so").toPath(), libFile.toPath())
            java.nio.file.Files.createSymbolicLink(java.io.File(tmpSub, "link-pkg.py").toPath(), pkgSource.toPath())
            java.nio.file.Files.createSymbolicLink(java.io.File(tmpDir, "link-ws-dir").toPath(), wsDir.toPath())
            val nested = java.io.File(tmpDir, "nested").apply { mkdirs() }
            java.nio.file.Files.createSymbolicLink(java.io.File(nested, "escape-deps").toPath(), java.io.File(projectBucketA, "deps").toPath())

            assertTrue(PythonHost.deleteTreeNoFollowLinks(libsDir))
            assertTrue(PythonHost.deleteTreeNoFollowLinks(tmpDir))
            assertFalse(java.nio.file.Files.exists(libsDir.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS))
            assertFalse(java.nio.file.Files.exists(tmpDir.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS))

            // 项目 .so、包源码、工作区源码逐字节不变；同桶另一 launch 与另一项目桶内容不动。
            assertTrue(libFile.readBytes().contentEquals(beforeLib))
            assertTrue(subFile.readBytes().contentEquals(beforeSub))
            assertTrue(pkgSource.readBytes().contentEquals(beforePkgSrc))
            assertTrue(wsSource.readBytes().contentEquals(beforeWsSrc))
            assertTrue(keepLibsB.isDirectory)
            assertTrue(keepTmpSibling.readText() == "do-not-delete")
            assertTrue(otherBucketFile.readText() == "other-bucket")
            assertTrue(projectDeps.list()!!.toSet() == setOf("libreal.so", "sub"))
            assertTrue(pkgSrcDir.list()!!.toSet() == setOf("__init__.py"))

            // 整个 tmp_dir / libs_dir 根路径若被替换成指向项目目录的软链：只删软链本身，绝不进目标目录。
            val tmpRootLink = PythonHost.debugTmpDir(home, bucketA, "root-link")
            tmpRootLink.parentFile.mkdirs()
            java.nio.file.Files.createSymbolicLink(tmpRootLink.toPath(), pkgSrcDir.toPath())
            assertTrue(PythonHost.deleteTreeNoFollowLinks(tmpRootLink))
            assertFalse(java.nio.file.Files.exists(tmpRootLink.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS))
            assertTrue(pkgSource.readBytes().contentEquals(beforePkgSrc))

            val libsRootLink = PythonHost.debugLibsDir(home, bucketA, "root-link")
            java.nio.file.Files.createSymbolicLink(libsRootLink.toPath(), wsDir.toPath())
            assertTrue(PythonHost.deleteTreeNoFollowLinks(libsRootLink))
            assertFalse(java.nio.file.Files.exists(libsRootLink.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS))
            assertTrue(wsSource.readBytes().contentEquals(beforeWsSrc))

            // 独立配置文件路径即便是软链也只删软链本身。
            val cfgLink = java.io.File(base, "python-debug-config-x.json")
            java.nio.file.Files.createSymbolicLink(cfgLink.toPath(), subFile.toPath())
            assertTrue(PythonHost.deleteTreeNoFollowLinks(cfgLink))
            assertFalse(java.nio.file.Files.exists(cfgLink.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS))
            assertTrue(subFile.readBytes().contentEquals(beforeSub))
        } finally {
            PythonHost.deleteTreeNoFollowLinks(base)
        }
    }

    @Test
    fun `fault injection after builder start kills cooperative orphan debug child and cleans only own launch dirs`() {
        val base = java.nio.file.Files.createTempDirectory("zc-orphan-coop").toFile()
        var child: Process? = null
        try {
            val home = java.io.File(base, "home")
            val bucket = "0123456789abcdef"
            val projectSo = java.io.File(PythonHost.projectBucketDir(home, bucket), "deps/py-data/site-packages/libreal.so").apply {
                parentFile.mkdirs()
                writeBytes(byteArrayOf(9, 8, 7, 6))
            }
            val beforeSo = projectSo.readBytes()
            val libsDir = PythonHost.debugLibsDir(home, bucket, "fault-launch").apply { mkdirs() }
            val tmpDir = PythonHost.debugTmpDir(home, bucket, "fault-launch").apply { mkdirs() }
            val cfgFile = java.io.File(base, "run/python-debug-config-fault.json").apply { parentFile.mkdirs(); writeText("{}") }
            val siblingTmp = PythonHost.debugTmpDir(home, bucket, "sibling-launch").apply { mkdirs() }
            java.io.File(siblingTmp, "keep.txt").writeText("sibling")
            // tmp 里放指向项目 .so 的软链：kill 后 NOFOLLOW 清理不得伤 .so。
            java.nio.file.Files.createSymbolicLink(java.io.File(tmpDir, "link.so").toPath(), projectSo.toPath())

            child = ProcessBuilder("/bin/sh", "-c", "sleep 30").start()
            assertTrue("故障注入前子进程必须在运行", child!!.isAlive)

            // 模拟 PythonHost.spawn 在 builder.start() 成功后因 Thread.start()/OOM 抛异常进入 catch 的完整清理路径。
            var caught: Throwable? = null
            try {
                throw OutOfMemoryError("injected OOM after builder.start()")
            } catch (error: Throwable) {
                caught = error
                PythonHost.stopOrphanedDebugChildAndCleanup(child, cfgFile, libsDir, tmpDir)
            }
            assertTrue(caught is OutOfMemoryError)
            assertTrue("清理后孤儿调试子进程必须已退出", child.waitFor(2, java.util.concurrent.TimeUnit.SECONDS))
            assertFalse(child.isAlive)
            assertFalse(java.nio.file.Files.exists(libsDir.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS))
            assertFalse(java.nio.file.Files.exists(tmpDir.toPath(), java.nio.file.LinkOption.NOFOLLOW_LINKS))
            assertFalse(cfgFile.exists())
            assertTrue("项目 .so 不得被清理破坏", projectSo.readBytes().contentEquals(beforeSo))
            assertTrue("同桶其它 launch 目录不得被误删", java.io.File(siblingTmp, "keep.txt").isFile)
        } finally {
            runCatching { child?.destroyForcibly() }
            runCatching { child?.waitFor(1, java.util.concurrent.TimeUnit.SECONDS) }
            PythonHost.deleteTreeNoFollowLinks(base)
        }
    }

    @Test
    fun `orphan debug child cleanup escalates to destroyForcibly when child ignores SIGTERM`() {
        val base = java.nio.file.Files.createTempDirectory("zc-orphan-stubborn").toFile()
        var child: Process? = null
        try {
            val libsDir = java.io.File(base, "libs-launch").apply { mkdirs() }
            val tmpDir = java.io.File(base, "tmp-launch").apply { mkdirs() }
            val cfgFile = java.io.File(base, "cfg.json").apply { writeText("{}") }
            // 让 shell 忽略 SIGTERM 并 exec sleep（SIG_IGN 跨 exec 保留）：只有 destroyForcibly 能杀掉。
            child = ProcessBuilder("/bin/sh", "-c", "trap '' TERM; exec sleep 30").start()
            assertTrue(child!!.isAlive)

            PythonHost.stopOrphanedDebugChildAndCleanup(child, cfgFile, libsDir, tmpDir)
            assertTrue("忽略 SIGTERM 的孤儿进程也必须被 destroyForcibly 收掉", child.waitFor(2, java.util.concurrent.TimeUnit.SECONDS))
            assertFalse(child.isAlive)
            assertFalse(libsDir.exists())
            assertFalse(tmpDir.exists())
            assertFalse(cfgFile.exists())
        } finally {
            runCatching { child?.destroyForcibly() }
            runCatching { child?.waitFor(1, java.util.concurrent.TimeUnit.SECONDS) }
            PythonHost.deleteTreeNoFollowLinks(base)
        }
    }

    @Test
    fun `trusted workspace must be direct real child directory of workspace root`() {
        val base = java.nio.file.Files.createTempDirectory("zc-ws-check").toFile()
        try {
            val root = java.io.File(base, ".zcode/workspace").apply { mkdirs() }
            val good = java.io.File(root, "proj-a").apply { mkdirs() }
            val nested = java.io.File(good, "sub").apply { mkdirs() }
            assertTrue(PythonHost.isDirectChildDirectory(root, good.path))
            assertFalse(PythonHost.isDirectChildDirectory(root, root.path))
            assertFalse(PythonHost.isDirectChildDirectory(root, nested.path))
            assertFalse(PythonHost.isDirectChildDirectory(root, java.io.File(base, "outside").apply { mkdirs() }.path))
            assertFalse(PythonHost.isDirectChildDirectory(root, java.io.File(root, "missing").path))
            if (runCatching { java.nio.file.Files.createSymbolicLink(java.io.File(root, "link").toPath(), good.toPath()); true }.getOrDefault(false)) {
                assertFalse("符号链接叶不算 broker 的真实工作区目录", PythonHost.isDirectChildDirectory(root, java.io.File(root, "link").path))
            }
        } finally {
            PythonHost.deleteTreeNoFollowLinks(base)
        }
    }
}
