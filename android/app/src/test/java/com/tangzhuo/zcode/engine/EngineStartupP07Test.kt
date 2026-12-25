package com.tangzhuo.zcode.engine

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * P0-7 引擎安装/启动、外部解压中止、FGS 故障注入、熔断与状态机、glibc/GCC/.installed 恢复的正向回归。
 */
class EngineStartupP07Test {
    @get:Rule
    val temporary = TemporaryFolder()

    private val cleanups = mutableListOf<() -> Unit>()

    @After
    fun tearDown() {
        cleanups.asReversed().forEach { runCatching { it() } }
        cleanups.clear()
        ExternalExtractRunner.stopAll()
        assertTrue("外部解压进程必须全部回收", awaitUntil(3_000) { ExternalExtractRunner.activeCount() == 0 })
    }

    private fun awaitUntil(timeoutMs: Long, cond: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (cond()) return true
            Thread.sleep(15)
        }
        return cond()
    }

    private fun assertNoPortOrTokenFields(type: Class<*>) {
        val methodNames = type.methods.map { it.name }.toSet()
        assertFalse("$type must not expose getPort", "getPort" in methodNames)
        assertFalse("$type must not expose getToken", "getToken" in methodNames)
        assertFalse("$type must not expose getBrowserPort", "getBrowserPort" in methodNames)
        assertFalse("$type must not expose getBrowserToken", "getBrowserToken" in methodNames)
    }

    // ── EngineState / 熔断 ──────────────────────────────────────────────

    @Test
    fun `EngineState Starting and Failed carry no port or token and Ready carries full bridge port and token`() {
        assertEquals(0, EngineState.Starting::class.java.methods.count { it.name == "getBrowserPort" || it.name == "getToken" })
        val failed = EngineState.Failed("reason-x")
        assertEquals("reason-x", failed.reason)
        assertNoPortOrTokenFields(EngineState.Failed::class.java)

        val ready = EngineState.Ready(host = "127.0.0.1", port = 12345, token = "tok", version = "4.0.0", browserPort = 23456, browserToken = "btok")
        assertEquals(12345, ready.port)
        assertEquals("tok", ready.token)
        assertEquals(23456, ready.browserPort)
        assertEquals("btok", ready.browserToken)
    }

    @Test
    fun `circuit breaker keeps 1s 2s 4s backoff then stops auto restart and manual reset restores`() {
        val b = EngineCircuitBreaker(maxFailures = 3, windowMs = 600_000L)
        val d1 = b.recordFailure(1_000)
        val d2 = b.recordFailure(2_000)
        val d3 = b.recordFailure(3_000)
        val d4 = b.recordFailure(4_000)
        assertEquals(listOf(true, true, true), listOf(d1.autoRestart, d2.autoRestart, d3.autoRestart))
        assertEquals(listOf(1_000L, 2_000L, 4_000L), listOf(d1.retryDelayMs, d2.retryDelayMs, d3.retryDelayMs))
        assertFalse(d4.autoRestart)

        // 窗口过期后重新计数
        val freshWindow = b.recordFailure(4_000L + 600_001L)
        assertTrue(freshWindow.autoRestart)
        assertEquals(1_000L, freshWindow.retryDelayMs)

        b.reset()
        assertEquals(1, b.recordFailure(10_000L).failureCount)
    }

    // ── EngineServiceLauncher：FGS 注入 / 立即返回 / 线程分工 / 去重 / 通知隔离 ──

    @Test
    fun `inner startForeground failure records reason stopSelf once and never installs`() {
        val fgCalls = AtomicInteger(0)
        val installCalls = AtomicInteger(0)
        val nodeCalls = AtomicInteger(0)
        val stopSelf = Collections.synchronizedList(mutableListOf<Pair<String, Boolean>>())
        val records = Collections.synchronizedList(mutableListOf<Pair<String, Boolean>>())
        val launcher = EngineServiceLauncher(
            startForeground = { fgCalls.incrementAndGet(); throw IllegalStateException("injected FGS refusal") },
            runInstall = { installCalls.incrementAndGet(); File("/unused") },
            launchNode = { _, _, _ -> nodeCalls.incrementAndGet() },
            onStopSelf = { reason, fgs -> stopSelf += reason to fgs },
            recordFailure = { reason, fgs -> records += reason to fgs },
        )

        assertFalse(launcher.ensureForeground())
        repeat(5) { assertFalse(launcher.start("admin-token")) }

        assertEquals("内层 FGS 只尝试一次（失败缓存）", 1, fgCalls.get())
        assertEquals("FGS 失败绝不进入安装", 0, installCalls.get())
        assertEquals(0, nodeCalls.get())
        assertEquals(1, stopSelf.size)
        assertTrue(stopSelf[0].second)
        assertEquals(1, records.size)
        assertEquals(stopSelf, records.map { it.first to it.second })
        val state = launcher.state.value
        assertTrue(state is EngineLaunchState.Failed)
        assertTrue((state as EngineLaunchState.Failed).fgsFailure)
        assertTrue(state.reason.contains("injected FGS refusal"))
        assertNoPortOrTokenFields(EngineLaunchState.Failed::class.java)
    }

    @Test
    fun `install failure reports non fgs failure once skips notifier and fresh launcher retry succeeds`() {
        val installCalls = AtomicInteger(0)
        val nodeCalls = AtomicInteger(0)
        val notifierCalls = AtomicInteger(0)
        val stopSelf = Collections.synchronizedList(mutableListOf<Pair<String, Boolean>>())
        val records = Collections.synchronizedList(mutableListOf<Pair<String, Boolean>>())

        val failing = EngineServiceLauncher(
            startForeground = { },
            runInstall = { installCalls.incrementAndGet(); throw IllegalStateException("engine.zip staging failed") },
            launchNode = { _, _, _ -> nodeCalls.incrementAndGet() },
            onStopSelf = { reason, fgs -> stopSelf += reason to fgs },
            onNotifierStart = { notifierCalls.incrementAndGet() },
            recordFailure = { reason, fgs -> records += reason to fgs },
        )
        assertTrue(failing.start("tok"))
        assertTrue(awaitUntil(3_000) { stopSelf.size == 1 })
        assertEquals(1, installCalls.get())
        assertEquals(0, nodeCalls.get())
        assertEquals("安装失败不启动通知", 0, notifierCalls.get())
        assertEquals(listOf("engine.zip staging failed" to false), stopSelf.toList())
        assertEquals(stopSelf.toList(), records.toList())
        assertTrue(failing.state.value is EngineLaunchState.Failed)
        assertFalse((failing.state.value as EngineLaunchState.Failed).fgsFailure)

        // 界面进程重试拉起新服务实例：新的 launcher 正常安装到 NodeLaunched，并启动一次通知
        val retry = EngineServiceLauncher(
            startForeground = { },
            runInstall = { File("/tmp/retry-engine") },
            launchNode = { _, _, _ -> nodeCalls.incrementAndGet() },
            onStopSelf = { _, _ -> throw AssertionError("retry must succeed") },
            onNotifierStart = { notifierCalls.incrementAndGet() },
        )
        cleanups += { retry.stop() }
        assertTrue(retry.start("tok"))
        assertTrue(awaitUntil(3_000) { retry.state.value == EngineLaunchState.NodeLaunched })
        assertEquals(1, nodeCalls.get())
        assertEquals(1, notifierCalls.get())
    }

    @Test
    fun `start returns immediately install on background install thread Node on node-main thread and notifier failure isolated`() {
        val installEntered = CountDownLatch(1)
        val releaseInstall = CountDownLatch(1)
        val installDone = CountDownLatch(1)
        val nodeRan = CountDownLatch(1)
        val stopSelfCalls = AtomicInteger(0)
        val notifierCalls = AtomicInteger(0)

        val caller = Thread.currentThread()
        var installThread: Thread? = null
        var nodeThread: Thread? = null

        val launcher = EngineServiceLauncher(
            startForeground = { },
            runInstall = { cancelCheck ->
                installThread = Thread.currentThread()
                installEntered.countDown()
                releaseInstall.await(5, TimeUnit.SECONDS)
                assertFalse(cancelCheck())
                File("/tmp/engine-dir").also { installDone.countDown() }
            },
            launchNode = { _, token, _ ->
                assertEquals("tok-1", token)
                // 与 EngineService.spawnNodeWorker 一致：另起独立 node-main 线程跑 Node，立即返回
                val t = Thread(null, { nodeThread = Thread.currentThread(); nodeRan.countDown() }, "node-main", 16L * 1024 * 1024)
                t.start()
            },
            onStopSelf = { _, _ -> stopSelfCalls.incrementAndGet() },
            onNotifierStart = { notifierCalls.incrementAndGet(); throw IllegalStateException("notifier exploded") },
        )
        cleanups += { launcher.stop() }

        val began = System.nanoTime()
        assertTrue(launcher.start("tok-1"))
        val returnMs = (System.nanoTime() - began) / 1_000_000.0
        assertTrue("launcher.start 必须立即返回（实测 $returnMs ms）", returnMs < 300)

        assertTrue(installEntered.await(2, TimeUnit.SECONDS))
        assertFalse("安装线程仍卡在安装阶段时 start 已经返回", installDone.count == 0L)
        assertEquals(EngineLaunchState.Installing, launcher.state.value)
        releaseInstall.countDown()

        assertTrue(nodeRan.await(3, TimeUnit.SECONDS))
        assertTrue(awaitUntil(3_000) { launcher.state.value == EngineLaunchState.NodeLaunched })
        assertNotNull(installThread)
        assertNotNull(nodeThread)
        assertNotSame(caller, installThread)
        assertNotSame(caller, nodeThread)
        assertNotSame(installThread, nodeThread)
        assertTrue(installThread!!.name.startsWith("engine-install-"))
        assertEquals("node-main", nodeThread!!.name)
        assertEquals("通知启动在 Node 拉起后调用一次，抛错被隔离", 1, notifierCalls.get())
        assertEquals("通知异常绝不能触发引擎失败 stopSelf", 0, stopSelfCalls.get())
        assertEquals(EngineLaunchState.NodeLaunched, launcher.state.value)
    }

    @Test
    fun `concurrent and repeated starts dedupe to one install and one node`() {
        val installCalls = AtomicInteger(0)
        val nodeCalls = AtomicInteger(0)
        val release = CountDownLatch(1)
        val entered = CountDownLatch(1)
        val launcher = EngineServiceLauncher(
            startForeground = { },
            runInstall = {
                installCalls.incrementAndGet()
                entered.countDown()
                release.await(5, TimeUnit.SECONDS)
                File("/tmp/eng")
            },
            launchNode = { _, _, _ -> nodeCalls.incrementAndGet() },
            onStopSelf = { _, _ -> throw AssertionError("should not stopSelf") },
        )
        cleanups += { launcher.stop() }

        val pool = Executors.newFixedThreadPool(10)
        try {
            val startResults = (1..10).map {
                pool.submit<Boolean> { launcher.start("tok") }
            }.map { it.get(3, TimeUnit.SECONDS) }
            assertEquals(1, startResults.count { it })
            assertTrue(entered.await(2, TimeUnit.SECONDS))
            // 模拟 bind / 连续 start：此时仍在安装中，也不能再起安装
            repeat(5) { assertFalse(launcher.start("tok")) }
            release.countDown()
            assertTrue(awaitUntil(3_000) { launcher.state.value == EngineLaunchState.NodeLaunched })
            assertEquals(1, installCalls.get())
            assertEquals(1, nodeCalls.get())
            assertEquals(1L, launcher.startGeneration) // 只有真正受理的一次递增了 startGeneration
        } finally {
            pool.shutdownNow()
        }
    }

    @Test
    fun `stop interrupts install thread aborts external extract process and prevents late Node launch`() {
        val releaseInstall = CountDownLatch(1)
        val installEntered = CountDownLatch(1)
        val installInterrupted = AtomicBoolean(false)
        val nodeCalls = AtomicInteger(0)
        val launcher = EngineServiceLauncher(
            startForeground = { },
            runInstall = {
                installEntered.countDown()
                try {
                    releaseInstall.await(5, TimeUnit.SECONDS)
                } catch (ie: InterruptedException) {
                    installInterrupted.set(true)
                    Thread.currentThread().interrupt()
                }
                File("/tmp/should-not-launch")
            },
            launchNode = { _, _, _ -> nodeCalls.incrementAndGet() },
            onStopSelf = { _, _ -> },
        )

        // 起一个真正的外部解压模拟进程（cat 等 stdin / sleep 30），验证 stop 会杀掉它。
        val procStarted = CountDownLatch(1)
        val procResult = AtomicReference<Boolean?>(null)
        val procThread = Thread({
            val r = ExternalExtractRunner.runManagedProcess(
                command = listOf("/bin/sleep", "30"),
                envPath = null,
                logFile = File(temporary.root, "extract.log"),
                openInput = null,
                onProcessStarted = { procStarted.countDown() },
            )
            procResult.set(r)
        }, "test-extract-process")
        procThread.start()
        assertTrue(procStarted.await(3, TimeUnit.SECONDS))
        assertEquals(1, ExternalExtractRunner.activeCount())

        assertTrue(launcher.start("tok"))
        assertTrue(installEntered.await(2, TimeUnit.SECONDS))

        val began = System.currentTimeMillis()
        launcher.stop()
        launcher.stop() // 幂等
        assertTrue("launcher.stop 必须立即返回", System.currentTimeMillis() - began < 500)

        procThread.join(5_000)
        assertFalse("外部解压子进程线程必须结束，不能挂 30 秒", procThread.isAlive)
        assertEquals(false, procResult.get())
        assertTrue("在途安装线程被中断", awaitUntil(2_000) { installInterrupted.get() })
        Thread.sleep(150)
        assertEquals("stop 之后绝不拉起 Node", 0, nodeCalls.get())
        assertEquals(EngineLaunchState.Stopped, launcher.state.value)
    }

    // ── 外部解压子进程 25% / 75% 中断 ──────────────────────────────────────

    @Test
    fun `external extract pipeline aborts at 25 and 75 percent kills child and cleans staging`() {
        val payload = ByteArray(64 * 1024 * 40) { (it % 251).toByte() } // ~2.5MB -> 64KB 块约 40 块

        for ((fractionName, abortAtChunk) in listOf("25%" to 10, "75%" to 30)) {
            val staging = File(temporary.root, "stage-$fractionName").apply { mkdirs() }
            val partialOut = File(staging, "partial.bin")
            val chunks = AtomicInteger(0)
            val began = System.currentTimeMillis()
            val ok = ExternalExtractRunner.runManagedProcess(
                command = listOf("/bin/sh", "-c", "cat > \"$1\"", "test", partialOut.path),
                envPath = null,
                logFile = File(temporary.root, "log-$fractionName.txt"),
                openInput = { ByteArrayInputStream(payload) },
                shouldAbort = { chunks.get() >= abortAtChunk },
                beforeChunk = { chunks.incrementAndGet() },
            )
            // 调用方 finally 清 staging（与 GlibcInclude/GccToolchain 一样）
            ToolchainLinks.deleteTree(staging)

            assertFalse("abort at $fractionName must return false", ok)
            assertTrue("abort at $fractionName took too long", System.currentTimeMillis() - began < 5_000)
            assertFalse("staging 目录清理后不得残留", staging.exists())
            assertTrue("active 子进程表必须清空", awaitUntil(2_000) { ExternalExtractRunner.activeCount() == 0 })
        }

        // 下一次完整跑可恢复成功
        val dest = File(temporary.root, "recovered-staging").apply { mkdirs() }
        val ok = ExternalExtractRunner.runManagedProcess(
            command = listOf("/bin/sh", "-c", "cat > \"$1\"", "test", File(dest, "ok.bin").path),
            envPath = null,
            logFile = File(temporary.root, "log-recovered.txt"),
            openInput = { ByteArrayInputStream(payload) },
        )
        assertTrue(ok)
        assertArrayEquals(payload, File(dest, "ok.bin").readBytes())
        ToolchainLinks.deleteTree(dest)
    }

    // ── installAssetZipInto：staging、坏标记、25%/75% 中断恢复 ─────────────

    private fun zipBytes(entries: List<Pair<String, String>>): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        ZipOutputStream(out).use { z ->
            for ((name, content) in entries) {
                z.putNextEntry(ZipEntry(name))
                z.write(content.toByteArray(Charsets.UTF_8))
                z.closeEntry()
            }
        }
        return out.toByteArray()
    }

    private fun stagingCount(root: File): Int =
        root.listFiles()?.count { it.name.startsWith(".staging-") } ?: 0

    @Test
    fun `installAssetZipInto writes marker inside staging publishes atomically and replaces directory marker`() {
        val root = File(temporary.root, "engine-root").apply { mkdirs() }
        val version = "0123456789abcdef"
        val zip = zipBytes(listOf("main.js" to "console.log(1)", "lib/a.txt" to "abc"))

        val dir = EngineInstaller.installAssetZipInto(root, version, "engine", { ByteArrayInputStream(zip) })
        assertEquals(version, dir.name)
        assertTrue(File(dir, "main.js").isFile)
        assertTrue(File(dir, ".installed").isFile)
        assertEquals(version, File(dir, ".installed").readText())
        assertEquals(0, stagingCount(root))

        // 第二次命中 marker 不再读 zip
        EngineInstaller.installAssetZipInto(root, version, "engine", { throw AssertionError("must not reopen zip") })

        // 把 `.installed` 变成目录（坏标记） -> 重解并原子替换
        assertTrue(File(dir, ".installed").delete())
        assertTrue(File(dir, ".installed").mkdirs())
        val fixed = EngineInstaller.installAssetZipInto(root, version, "engine", { ByteArrayInputStream(zip) })
        assertTrue(fixed.isDirectory)
        assertTrue(File(fixed, ".installed").isFile)
        assertEquals(0, stagingCount(root))
    }

    @Test
    fun `installAssetZipInto interruption leaves old version and staging clean and next run recovers`() {
        val root = File(temporary.root, "eng-root2").apply { mkdirs() }
        val v1 = "1111111111111111"
        val v2 = "2222222222222222"
        val zip = zipBytes(listOf("main.js" to "new", "f1" to "1", "f2" to "2", "f3" to "3"))

        EngineInstaller.installAssetZipInto(root, v1, "engine", { ByteArrayInputStream(zip) })
        val oldMainBytes = File(root, "$v1/main.js").readBytes()

        for (cancelAfterChecks in listOf(2, 4)) {
            val checks = AtomicInteger(0)
            val failed = runCatching {
                EngineInstaller.installAssetZipInto(
                    root, v2, "engine", { ByteArrayInputStream(zip) },
                    cancelCheck = { checks.incrementAndGet() >= cancelAfterChecks },
                )
            }
            assertTrue("中断必须失败抛出，不能返回假成功 ($cancelAfterChecks)", failed.isFailure)
            assertFalse("失败时新版本目录绝不能出现", File(root, v2).exists())
            assertEquals("staging 必须清干净", 0, stagingCount(root))
            assertTrue(File(root, v1).isDirectory)
            assertArrayEquals(oldMainBytes, File(root, "$v1/main.js").readBytes())
        }

        // 下一次恢复成功，旧版本被清理
        val installed = EngineInstaller.installAssetZipInto(root, v2, "engine", { ByteArrayInputStream(zip) })
        assertTrue(installed.isDirectory)
        assertFalse(File(root, v1).exists())
        assertEquals(0, stagingCount(root))
    }

    // ── GlibcInclude 正向恢复 ─────────────────────────────────────────────

    private val glibcHeaders = listOf(
        "stdio.h",
        "aarch64-linux-gnu/asm/errno.h",
        "linux/netfilter/xt_CONNMARK.h",
        "linux/netfilter/xt_connmark.h",
    )

    private fun writeGlibcTree(dir: File, totalFiles: Int = 1355) {
        dir.mkdirs()
        for (rel in glibcHeaders) {
            val f = File(dir, rel)
            f.parentFile?.mkdirs()
            f.writeText("// $rel\n")
        }
        // CASE_PAIR 在大小写不敏感 APFS 上共享一个物理 inode，按实际物理普通文件数补足。
        var existing = Files.walk(dir.toPath()).use { s ->
            s.filter { Files.isRegularFile(it, java.nio.file.LinkOption.NOFOLLOW_LINKS) }.count().toInt()
        }
        var extra = 0
        while (existing < totalFiles) {
            val f = File(dir, "extra/h_${extra.toString().padStart(4, '0')}.h")
            f.parentFile?.mkdirs()
            f.writeText("// extra $extra\n")
            existing++
            extra++
        }
    }

    private fun withArchive(engineDir: File, suite: String) {
        val a = GlibcInclude.archive(engineDir, suite)
        a.parentFile?.mkdirs()
        a.writeText("synthetic archive $suite")
    }

    @Test
    fun `glibc selfCheck must pass before marker and marker as directory returns failure or recovers cleanly`() {
        val engineDir = File(temporary.root, "glibc-1").apply { mkdirs() }
        withArchive(engineDir, "231")
        var calls = 0

        // 1) 残缺 extract（只写 stdio.h） -> 返回 false，不写标记，清掉半成品目录。
        val first = GlibcInclude.installSuite(engineDir, "231", extract = { _, dir ->
            calls++
            val f = File(dir, "stdio.h")
            f.parentFile?.mkdirs()
            f.writeText("// only stdio\n")
            true
        })
        assertFalse(first)
        assertFalse(GlibcInclude.marker(engineDir, "231").exists())
        assertFalse("自检不过的半成品目录不留", GlibcInclude.suiteDir(engineDir, "231").exists())

        // 2) 第二次给完整 4 个头 -> 成功写标记。
        val second = GlibcInclude.installSuite(engineDir, "231", extract = { _, dir -> calls++; writeGlibcTree(dir); true })
        assertTrue(second)
        assertEquals(2, calls)
        val marker = GlibcInclude.marker(engineDir, "231")
        assertTrue(marker.isFile)
        assertEquals("231", marker.readText())

        // 3) 标记命中且自检过：不再解压。
        assertTrue(GlibcInclude.installSuite(engineDir, "231", extract = { _, _ -> throw AssertionError("must not extract") }))
        assertEquals(2, calls)

        // 4) 有标记但文件被删（坏标记假完整） -> 不短路，重新解压恢复。
        assertTrue(File(GlibcInclude.suiteDir(engineDir, "231"), "stdio.h").delete())
        assertTrue(GlibcInclude.installSuite(engineDir, "231", extract = { _, dir -> calls++; writeGlibcTree(dir); true }))
        assertEquals(3, calls)
        assertTrue(File(GlibcInclude.suiteDir(engineDir, "231"), "stdio.h").isFile)

        // 5) 预置旧 `.installed` 为目录（坏标记），staging 内又生成目录 `.installed` 导致写标记失败 -> 返回 false、staging 清干净、
        //    正式目录不被污染；下次正常 extract 原子替换整个含目录标记的旧目录恢复成功。
        ToolchainLinks.deleteTree(GlibcInclude.suiteDir(engineDir, "231"))
        assertTrue(GlibcInclude.marker(engineDir, "231").mkdirs())
        val writeFail = GlibcInclude.installSuite(engineDir, "231", extract = { _, dir ->
            writeGlibcTree(dir, 1355)
            assertTrue(File(dir, ".installed").mkdirs())
            true
        })
        assertFalse("标记为目录写失败必须返回 false", writeFail)
        assertFalse(GlibcInclude.marker(engineDir, "231").isFile)
        assertTrue(File(engineDir, "glibc-include").listFiles().orEmpty().none { it.name.startsWith(".staging-") })

        // 下次正常 extract 恢复成功（原子替换含目录标记的旧 home）
        assertTrue(GlibcInclude.installSuite(engineDir, "231", extract = { _, dir -> writeGlibcTree(dir, 1355); true }))
        assertTrue(GlibcInclude.marker(engineDir, "231").isFile)
    }

    @Test
    fun `glibc symlink in extracted tree fails selfCheck and never touches external target`() {
        val engineDir = File(temporary.root, "glibc-sym").apply { mkdirs() }
        withArchive(engineDir, "241")
        val outside = File(temporary.root, "outside-secret.txt").apply { writeText("keep-me") }
        val ok = GlibcInclude.installSuite(engineDir, "241", extract = { _, dir ->
            writeGlibcTree(dir, 1444)
            Files.createSymbolicLink(File(dir, "escape.h").toPath(), outside.toPath())
            true
        })
        assertFalse(ok)
        assertFalse(GlibcInclude.marker(engineDir, "241").exists())
        assertTrue(outside.isFile)
        assertEquals("keep-me", outside.readText())
        assertFalse(GlibcInclude.suiteDir(engineDir, "241").exists())
    }

    // ── GccToolchain 锚点 / staging / 恢复 ─────────────────────────────────

    private fun writeGccData(home: File, withStdio: Boolean = true, withMarkerDir: Boolean = false) {
        val lib = File(home, "lib/gcc/aarch64-linux-android/16/libgcc.a")
        lib.parentFile?.mkdirs()
        lib.writeText("libgcc")
        if (withStdio) {
            File(home, "sysroot/include/stdio.h").apply { parentFile?.mkdirs(); writeText("stdio") }
        }
        if (withMarkerDir) {
            File(home, ".installed").mkdirs()
        }
    }

    @Test
    fun `GCC prepareData verifies anchors on marker hit reextracts on missing stdio and uses staging`() {
        val files = File(temporary.root, "gcc-files").apply { mkdirs() }
        val version = "0123456789abcdef"
        var calls = 0

        // 缺 stdio 的不完整解包：不写有效 home，staging 清掉。
        val incomplete = GccToolchain.prepareData(files, version, { home -> calls++; writeGccData(home, withStdio = false); true })
        assertNull(incomplete)
        assertFalse(File(files, "gcc/$version").exists())
        assertEquals(0, stagingCount(File(files, "gcc")))

        // 完整解包成功
        val first = GccToolchain.prepareData(files, version, { home -> calls++; writeGccData(home); true })
        assertNotNull(first)
        assertEquals(2, calls)
        assertTrue(File(first!!.home, ".installed").isFile)

        // 删掉 stdio.h 后第二次命中标记前检查锚点缺失 -> 必须重解（P07 probe3 反例转正向）
        val stdio = File(first.home, "sysroot/include/stdio.h")
        assertTrue(stdio.delete())
        assertFalse(stdio.exists())
        val second = GccToolchain.prepareData(files, version, { home -> calls++; writeGccData(home); true })
        assertNotNull(second)
        assertEquals(3, calls)
        assertTrue(stdio.isFile)
        assertTrue(File(files, "gcc").listFiles().orEmpty().none { it.name.startsWith(".staging-") })
    }

    @Test
    fun `GCC marker as directory or broken marker write returns null with staging cleaned and recovers next time`() {
        val files = File(temporary.root, "gcc-marker").apply { mkdirs() }
        val version = "abcdef0123456789"
        val home = File(files, "gcc/$version").apply { mkdirs() }
        File(home, ".installed").mkdirs() // 目录形式的标记

        // 旧 home 里 marker 是目录；staging 里 extract 也把 marker 建成目录 -> 写标记失败返回 null。
        val failed = GccToolchain.prepareData(files, version, { stg ->
            writeGccData(stg, withMarkerDir = true)
            true
        })
        assertNull(failed)
        assertEquals(0, stagingCount(File(files, "gcc")))
        // 旧目录保留未被误删成半覆盖
        assertTrue(home.isDirectory)

        // 下一次 extract 正常 -> 原子替换整个旧 home（连同里面的目录标记），返回正确 home。
        val ok = GccToolchain.prepareData(files, version, { stg -> writeGccData(stg); true })
        assertNotNull(ok)
        assertTrue(File(ok!!.home, ".installed").isFile)
        assertEquals(version, ok.home.name)
        assertEquals(0, stagingCount(File(files, "gcc")))
    }

    @Test
    fun `GCC 25 and 75 percent interruption during extract cleans staging keeps old version and recovers`() {
        val files = File(temporary.root, "gcc-interrupt").apply { mkdirs() }
        val v1 = "1111111111111111"
        val v2 = "2222222222222222"
        val old = GccToolchain.prepareData(files, v1, { writeGccData(it); true })!!
        assertTrue(GccToolchain.switchCurrent(files, old.home))

        for (abortedFlag in listOf(false, true)) {
            // abortedFlag=false：extractData 中途返回 false（外部 xz/tar 失败）；
            // abortedFlag=true：extractData 进行中 cancelCheck 变 true（外部停止到达），即使 extractData 返回 true 也不发布。
            val cancelled = AtomicBoolean(abortedFlag)
            val failed = GccToolchain.prepareDataCancellable(
                files, v2,
                cancelCheck = { cancelled.get() },
            ) { stg ->
                writeGccData(stg)
                if (abortedFlag) cancelled.set(true)
                abortedFlag
            }
            assertNull(failed)
            assertFalse(File(files, "gcc/$v2").exists())
            assertEquals(0, stagingCount(File(files, "gcc")))
            assertTrue(old.home.isDirectory)
            assertEquals(v1, ToolchainLinks.linkTarget(GccToolchain.currentLink(files)))
        }

        val recovered = GccToolchain.prepareData(files, v2, { writeGccData(it); true })
        assertNotNull(recovered)
        assertTrue(GccToolchain.switchCurrent(files, recovered!!.home))
        assertEquals(v2, ToolchainLinks.linkTarget(GccToolchain.currentLink(files)))
    }
}
