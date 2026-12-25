package com.tangzhuo.zcode.engine

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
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
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/**
 * P0-7 PythonService / PythonHost 启动后台化、Starting/Ready/Failed 状态、key 去重、角色隔离、停止中止与恢复正向回归。
 */
class PythonStartupP07Test {
    @get:Rule
    val temporary = TemporaryFolder()

    private val coordinators = Collections.synchronizedList(mutableListOf<PythonLaunchCoordinator>())
    private val fakeChildren = Collections.synchronizedList(mutableListOf<FakeChild>())

    @After
    fun tearDown() {
        coordinators.forEach { it.stopAll(); it.shutdownExecutor() }
        fakeChildren.forEach { it.finish(143) }
        coordinators.clear()
        fakeChildren.clear()
    }

    private fun awaitUntil(timeoutMs: Long = 3_000, cond: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (cond()) return true
            Thread.sleep(15)
        }
        return cond()
    }

    private class FakeChild(
        private val tag: String,
        private val exitCodeOnExit: Int = 0,
        autoAlive: Boolean = true,
    ) : PythonChildHandle {
        private val done = CountDownLatch(1)
        private val code = AtomicInteger(exitCodeOnExit)
        val alive = AtomicBoolean(autoAlive)
        val destroyCalls = AtomicInteger(0)

        override val isAlive: Boolean get() = alive.get()
        override val pid: Int get() = tag.hashCode()

        override fun destroy() {
            destroyCalls.incrementAndGet()
            finish(143)
        }

        fun finish(exit: Int) {
            code.set(exit)
            alive.set(false)
            done.countDown()
        }

        override fun awaitExit(): Int {
            done.await(10, TimeUnit.SECONDS)
            return code.get()
        }
    }

    private fun makeChild(tag: String): FakeChild = FakeChild(tag).also { fakeChildren += it }

    // ── PythonService 端口与角色白名单 ─────────────────────────────────────

    @Test
    fun `parseWorkerRequest and isValidWorkerLaunch enforce ports 1 to 65535 and role boundaries`() {
        for (badPort in listOf(Int.MIN_VALUE, -1, 0, 65536, 70000, Int.MAX_VALUE)) {
            assertNull("port $badPort must be rejected", PythonService.parseWorkerRequest(badPort, "tok", "python", "k", "/ws/a"))
            assertFalse("isValidWorkerLaunch port $badPort must reject", PythonService.isValidWorkerLaunch(PythonWorkerRequest(badPort, "tok", "python", "", "")))
        }
        assertNotNull(PythonService.parseWorkerRequest(1, "tok", "python", null))
        assertNotNull(PythonService.parseWorkerRequest(65535, "tok", "python-debug", "k", "/ws/a"))
        assertTrue(PythonService.isValidWorkerLaunch(PythonWorkerRequest(1, "tok", "python", "", "")))
        assertTrue(PythonService.isValidWorkerLaunch(PythonWorkerRequest(65535, "tok", "python-debug", "k", "/ws/a")))

        val debug = PythonService.parseWorkerRequest(12345, "tok", "python-debug", "rk-1", "/ws/forged")!!
        assertEquals("python-debug", debug.role)
        assertEquals("rk-1", debug.requestKey)
        for (role in listOf("python", "PYTHON-DEBUG", "debug", "", null)) {
            val normal = PythonService.parseWorkerRequest(12345, "tok", role, "rk-1", "/ws/forged")!!
            assertEquals("python", normal.role)
            assertEquals("", normal.workspace)
        }
        assertFalse(PythonService.isValidWorkerLaunch(PythonWorkerRequest(12345, "", "python", "")))
        assertFalse(PythonService.isValidWorkerLaunch(PythonWorkerRequest(12345, "tok", "python-debug", "", "/ws/a")))
    }

    // ── 串行后台管线与 Starting -> Ready ──────────────────────────────────

    @Test
    fun `prepare config start run in order on one serial background thread and Starting hides port token until Ready`() {
        val prepareEntered = CountDownLatch(1)
        val releasePrepare = CountDownLatch(1)
        val order = Collections.synchronizedList(mutableListOf<String>())
        val threads = Collections.synchronizedList(mutableListOf<Thread>())
        val caller = Thread.currentThread()
        val key = PythonWorkerKey("python", 23456, "tok-normal", "", "")

        val coord = PythonLaunchCoordinator(
            prepareRuntime = { abort ->
                order += "prepare"
                threads += Thread.currentThread()
                prepareEntered.countDown()
                releasePrepare.await(3, TimeUnit.SECONDS)
                !abort()
            },
            writeConfig = { k, _, abort ->
                order += "config"
                threads += Thread.currentThread()
                assertEquals(key, k)
                !abort()
            },
            startChild = { k, _, abort ->
                order += "start"
                threads += Thread.currentThread()
                assertEquals(23456, k.port)
                if (abort()) null else makeChild("n1")
            },
        )
        coordinators += coord

        val began = System.currentTimeMillis()
        coord.submit(key)
        val submitMs = System.currentTimeMillis() - began
        assertTrue("submit 必须非阻塞立即返回（${submitMs}ms）", submitMs < 150)

        assertTrue(prepareEntered.await(2, TimeUnit.SECONDS))
        val starting = coord.normalState.value
        assertTrue(starting is PythonWorkerState.Starting)
        assertEquals("python", (starting as PythonWorkerState.Starting).role)
        assertFalse("Starting 绝不带 getPort", PythonWorkerState.Starting::class.java.methods.any { it.name == "getPort" })
        assertFalse("Starting 绝不带 getToken", PythonWorkerState.Starting::class.java.methods.any { it.name == "getToken" })

        releasePrepare.countDown()
        assertTrue(awaitUntil(3_000) { coord.normalState.value is PythonWorkerState.Ready })
        val ready = coord.normalState.value as PythonWorkerState.Ready
        assertEquals(23456, ready.port)
        assertEquals("tok-normal", ready.token)
        assertEquals("python", ready.role)
        assertEquals(listOf("prepare", "config", "start"), order.toList())
        assertEquals("prepare/config/start 必须在同一个串行线程", 1, threads.toSet().size)
        assertNotEquals(caller, threads.first())
        assertEquals("python-worker-launch", threads.first().name)
        coord.stopAll()
    }

    @Test
    fun `dedup by full key concurrent submits and normal debug roles never mix`() {
        val prepCount = AtomicInteger(0)
        val startedKeys = Collections.synchronizedList(mutableListOf<PythonWorkerKey>())
        val children = Collections.synchronizedList(mutableListOf<FakeChild>())
        val coord = PythonLaunchCoordinator(
            prepareRuntime = { abort ->
                prepCount.incrementAndGet()
                Thread.sleep(80)
                !abort()
            },
            writeConfig = { _, _, abort -> !abort() },
            startChild = { k, _, abort ->
                if (abort()) null else makeChild("child-${k.role}-${startedKeys.size}").also {
                    children += it
                    startedKeys += k
                }
            },
        )
        coordinators += coord

        val wsA = File(temporary.root, "ws/proj-a").apply { mkdirs() }
        val wsB = File(temporary.root, "ws/proj-b").apply { mkdirs() }
        val wsAalt = "${wsA.parent}/./proj-a"
        val canonA = wsA.canonicalFile.path
        val canonAalt = File(wsAalt).canonicalFile.path
        assertEquals(canonA, canonAalt)

        // 1) 20 并发同 key submit -> 只跑一次管线
        val normalKey = PythonWorkerKey("python", 12345, "shared-token", "", "")
        val pool = Executors.newFixedThreadPool(10)
        try {
            (1..20).map { pool.submit { coord.submit(normalKey) } }.forEach { it.get(2, TimeUnit.SECONDS) }
        } finally {
            pool.shutdownNow()
        }
        assertTrue(awaitUntil(3_000) { coord.normalState.value is PythonWorkerState.Ready })
        assertEquals(1, prepCount.get())

        // 2) 相同端口+token 但角色为 python-debug -> 单独跑自己的管线，普通 worker 不被顶掉、状态不混
        val debugKey1 = PythonWorkerKey("python-debug", 12345, "shared-token", "rk-1", canonA)
        coord.submit(debugKey1)
        assertTrue(awaitUntil(3_000) { coord.debugState.value is PythonWorkerState.Ready })
        assertEquals(2, startedKeys.size)
        assertTrue(coord.normalState.value is PythonWorkerState.Ready)
        assertEquals("python", (coord.normalState.value as PythonWorkerState.Ready).role)
        assertEquals("python-debug", (coord.debugState.value as PythonWorkerState.Ready).role)

        // 3) 同一 debug key（含 canonical workspace 别名）重复 submit（start + onBind） -> 去重不再跑
        coord.submit(PythonWorkerKey("python-debug", 12345, "shared-token", "rk-1", canonAalt))
        Thread.sleep(200)
        assertEquals(2, startedKeys.size)

        // 4) 不同 canonical workspace 的新 debug -> 替换调试 worker，普通 worker 不受影响
        val debugKey2 = PythonWorkerKey("python-debug", 12345, "shared-token", "rk-1", wsB.canonicalFile.path)
        coord.submit(debugKey2)
        assertTrue(awaitUntil(3_000) { startedKeys.size == 3 && (coord.debugState.value as? PythonWorkerState.Ready)?.let { it.role == "python-debug" } == true && children.size == 3 })
        assertTrue("被替换的旧调试子进程已销毁", children[1].destroyCalls.get() >= 1 || !children[1].isAlive)
        assertEquals("普通 worker 子进程绝不因调试替换而销毁", 0, children[0].destroyCalls.get())
        assertTrue(children[0].isAlive)
        assertTrue(coord.normalState.value is PythonWorkerState.Ready)

        // 5) stopRole(debug) 只停调试，不动普通；stopRole(normal) 才停普通
        coord.stopRole(true)
        assertEquals(PythonWorkerState.Idle, coord.debugState.value)
        assertTrue(coord.normalState.value is PythonWorkerState.Ready)
        assertTrue(children[0].isAlive)
        coord.stopRole(false)
        assertEquals(PythonWorkerState.Idle, coord.normalState.value)
        assertFalse(children[0].isAlive)
    }

    @Test
    fun `stop aborts prepare at 25 and 75 percent without starting child and next start recovers`() {
        for (percent in listOf(25, 75)) {
            val steps = AtomicInteger(0)
            val targetStep = if (percent == 25) 5 else 15
            val reachedTarget = CountDownLatch(1)
            val startCalls = AtomicInteger(0)
            val coord = PythonLaunchCoordinator(
                prepareRuntime = { abort ->
                    for (i in 1..20) {
                        if (abort()) return@PythonLaunchCoordinator false
                        steps.incrementAndGet()
                        if (i == targetStep) reachedTarget.countDown()
                        Thread.sleep(15)
                    }
                    !abort()
                },
                writeConfig = { _, _, abort -> !abort() },
                startChild = { _, _, abort -> if (abort()) null else makeChild("never").also { startCalls.incrementAndGet() } },
            )
            coordinators += coord
            val key = PythonWorkerKey("python", 30000 + percent, "tok", "", "")
            coord.submit(key)
            assertTrue(reachedTarget.await(2, TimeUnit.SECONDS))
            assertEquals(PythonWorkerState.Starting("python"), coord.normalState.value)

            coord.stopRole(false) // 页面/服务停止，打断安装
            Thread.sleep(120) // 给正在执行的那一步最多 15ms sleep 收尾
            val stoppedSteps = steps.get()
            Thread.sleep(80)
            assertEquals("停止后准备必须立即中止，不能继续跑完剩余步骤", stoppedSteps, steps.get())
            assertTrue("中止步数必须远小于 20", stoppedSteps < 19)
            assertEquals("中止后绝不能起子进程", 0, startCalls.get())
            assertEquals(PythonWorkerState.Idle, coord.normalState.value)

            // 下次启动可恢复成功
            coord.submit(key)
            assertTrue(awaitUntil(3_000) { coord.normalState.value is PythonWorkerState.Ready })
            coord.stopRole(false)
        }
    }

    @Test
    fun `stop arriving inside startChild kills just spawned child and never publishes Ready`() {
        val childRef = java.util.concurrent.atomic.AtomicReference<FakeChild?>()
        lateinit var coord: PythonLaunchCoordinator
        coord = PythonLaunchCoordinator(
            prepareRuntime = { !it() },
            writeConfig = { _, _, abort -> !abort() },
            startChild = { _, _, _ ->
                val child = makeChild("racing-child")
                childRef.set(child)
                // 模拟 builder.start() 刚返回、发布前用户/服务发来停止
                coord.stopRole(false)
                child
            },
        )
        coordinators += coord
        coord.submit(PythonWorkerKey("python", 31234, "tok", "", ""))
        assertTrue(awaitUntil(3_000) { childRef.get() != null && childRef.get()!!.destroyCalls.get() > 0 })
        Thread.sleep(100)
        assertEquals("过期子进程绝不能发布 Ready", PythonWorkerState.Idle, coord.normalState.value)
        assertFalse(childRef.get()!!.isAlive)
    }

    @Test
    fun `stale failure does not overwrite newer generation and Failed state carries reason without port token`() {
        val gate1 = CountDownLatch(1)
        val entered1 = CountDownLatch(1)
        val attempt = AtomicInteger(0)
        val observedStates = Collections.synchronizedList(mutableListOf<PythonWorkerState>())
        val coord = PythonLaunchCoordinator(
            prepareRuntime = { abort ->
                val n = attempt.incrementAndGet()
                if (n == 1) {
                    entered1.countDown()
                    gate1.await(3, TimeUnit.SECONDS)
                    return@PythonLaunchCoordinator false // 第 1 代返回失败
                }
                !abort()
            },
            writeConfig = { _, _, abort -> !abort() },
            startChild = { k, _, abort -> if (abort()) null else makeChild("key-${k.requestKey}") },
        )
        coordinators += coord

        val key1 = PythonWorkerKey("python", 31111, "tok1", "k1", "")
        val key2 = PythonWorkerKey("python", 31112, "tok2", "k2", "")
        coord.submit(key1)
        assertTrue(entered1.await(2, TimeUnit.SECONDS))
        // 第 2 代在 1 还在执行时 submit：递增 generation 并把状态置为第 2 代的 Starting
        coord.submit(key2)
        gate1.countDown()
        Thread.sleep(100)
        assertFalse("第 1 代的失败绝不能把状态写成 Failed 覆盖第 2 代", coord.normalState.value is PythonWorkerState.Failed)
        assertTrue(awaitUntil(3_000) { coord.normalState.value is PythonWorkerState.Ready })
        assertEquals(31112, (coord.normalState.value as PythonWorkerState.Ready).port)
        coord.stopAll()

        // 单独验证 Failed 状态：不带端口/token，且后续同 key 手动重试可恢复
        val shouldFail = AtomicBoolean(true)
        val coord2 = PythonLaunchCoordinator(
            prepareRuntime = { !it() },
            writeConfig = { _, _, _ -> if (shouldFail.get()) throw RuntimeException("config disk full") else true },
            startChild = { _, _, _ -> makeChild("retry-child") },
        )
        coordinators += coord2
        val key = PythonWorkerKey("python", 32123, "tok-x", "", "")
        coord2.submit(key)
        assertTrue(awaitUntil(3_000) { coord2.normalState.value is PythonWorkerState.Failed })
        val failed = coord2.normalState.value as PythonWorkerState.Failed
        assertEquals("python", failed.role)
        assertTrue(failed.reason.isNotEmpty())
        assertFalse(PythonWorkerState.Failed::class.java.methods.any { it.name == "getPort" || it.name == "getToken" })
        coord2.submit(PythonWorkerKey("python", 32123, "tok-x", "", "").let { it }) // 失败后锁死测试（shouldFail 仍 true）
        Thread.sleep(100)
        shouldFail.set(false)
        coord2.submit(key) // 同 key 再次 submit 也能恢复（失败后不锁 key）
        assertTrue(awaitUntil(3_000) { coord2.normalState.value is PythonWorkerState.Ready })
    }

    @Test
    fun `normal child exit schedules backoff restart but debug child exit never auto restarts`() {
        val scheduled = Collections.synchronizedList(mutableListOf<Pair<Long, () -> Unit>>())
        val normalHandles = Collections.synchronizedList(mutableListOf<FakeChild>())
        val debugHandles = Collections.synchronizedList(mutableListOf<FakeChild>())

        val coord = PythonLaunchCoordinator(
            prepareRuntime = { !it() },
            writeConfig = { _, _, _ -> true },
            startChild = { k, _, abort ->
                if (abort()) null else makeChild("c-${k.role}-${if (k.debug) debugHandles.size else normalHandles.size}").also {
                    if (k.debug) debugHandles += it else normalHandles += it
                }
            },
            scheduleRestart = { delayMs, task -> scheduled += delayMs to task },
        )
        coordinators += coord

        val normalKey = PythonWorkerKey("python", 33001, "tok", "", "")
        coord.submit(normalKey)
        assertTrue(awaitUntil(3_000) { coord.normalState.value is PythonWorkerState.Ready && normalHandles.size == 1 })

        // 普通子进程崩溃退出（活不到 10 秒）-> 200ms 退避后重启
        normalHandles[0].finish(1)
        assertTrue(awaitUntil(3_000) { scheduled.size == 1 && coord.normalState.value is PythonWorkerState.Starting })
        assertEquals(200L, scheduled[0].first)
        assertTrue("退避未到点前尚未重新起子进程", normalHandles.size == 1)

        scheduled[0].second.invoke() // 执行退避到期后的重启任务
        assertTrue(awaitUntil(3_000) { normalHandles.size == 2 && coord.normalState.value is PythonWorkerState.Ready })
        assertTrue(coord.normalState.value is PythonWorkerState.Ready)

        // 调试子进程退出绝不自动重启：exit=0 -> Idle，exit!=0 -> Failed，scheduled 数量都不变
        val debugKey = PythonWorkerKey("python-debug", 33002, "dtok", "rk", "/ws/p")
        coord.submit(debugKey)
        assertTrue(awaitUntil(3_000) { debugHandles.size == 1 && coord.debugState.value is PythonWorkerState.Ready })
        debugHandles[0].finish(0)
        assertTrue(awaitUntil(3_000) { coord.debugState.value == PythonWorkerState.Idle })
        assertEquals(1, scheduled.size)

        coord.submit(debugKey)
        assertTrue(awaitUntil(3_000) { debugHandles.size == 2 && coord.debugState.value is PythonWorkerState.Ready })
        debugHandles[1].finish(2)
        assertTrue(awaitUntil(3_000) { coord.debugState.value is PythonWorkerState.Failed })
        Thread.sleep(100)
        assertEquals(1, scheduled.size)
        assertEquals(2, debugHandles.size)
        coord.stopAll()
    }

    // ── prepareRuntimeInto 真文件系统 staging / 25%、75% 中断 / 恢复 ─────────

    private fun zipOf10(prefix: String): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        ZipOutputStream(out).use { z ->
            for (i in 0 until 10) {
                z.putNextEntry(ZipEntry("$prefix/entry$i.txt"))
                z.write("data-$i".toByteArray(Charsets.UTF_8))
                z.closeEntry()
            }
        }
        return out.toByteArray()
    }

    private object SyntheticAssets {
        fun create(assets: Map<String, ByteArray>, openCount: AtomicInteger): RuntimeAssetSource = RuntimeAssetSource(
            list = { path -> if (path == "chaquopy") arrayOf("stdlib-common.imy", "bootstrap.imy") else emptyArray() },
            open = { path -> openCount.incrementAndGet(); ByteArrayInputStream(assets.getValue(path)) },
        )
    }

    private fun syntheticAssetsMap(): Map<String, ByteArray> = mapOf(
        "chaquopy/stdlib-common.imy" to "stdlib-common-v2".toByteArray(),
        "chaquopy/bootstrap.imy" to "bootstrap-v2".toByteArray(),
        "chaquopy/requirements-common.imy" to zipOf10("sitepkg"),
        "chaquopy/app.imy" to zipOf10("apppkg"),
        "chaquopy/stdlib-arm64-v8a.imy" to zipOf10("nativepkg"),
    )

    @Test
    fun `prepareRuntimeInto aborts at 25 and 75 percent keeps old runtime intact cleans staging and next run recovers`() {
        val assets = syntheticAssetsMap()
        // 总回调数：2 个树文件 + 30 个 zip 条目 = 32 -> 25% 约第 8 个，75% 约第 24 个
        for (abortAt in listOf(8, 24)) {
            val baseDir = File(temporary.root, "py-runtime-$abortAt").apply { mkdirs() }
            // 预置一套旧的可用运行时（stamp=111）
            val oldRoot = File(baseDir, "chaquopy").apply { mkdirs() }
            File(oldRoot, "stdlib-common.imy").writeText("old-stdlib")
            val oldExt = File(baseDir, "chaquopy-ext/site").apply { mkdirs() }
            File(oldExt, "old-keep.txt").writeText("old-site-data")
            File(baseDir, "chaquopy-ext/.stamp").writeText("111")

            val aborted = AtomicBoolean(false)
            val openCount = AtomicInteger(0)
            val source = SyntheticAssets.create(assets, openCount)

            val ok = prepareRuntimeInto(
                filesDir = baseDir,
                apkTime = 222L,
                source = source,
                shouldAbort = { aborted.get() },
                onEntryPrepared = { idx -> if (idx == abortAt) aborted.set(true) },
            )
            assertFalse("在 #$abortAt 处中止必须返回 false", ok)
            assertFalse("中止后不能有 staging 残留", baseDir.listFiles().orEmpty().any { it.name.startsWith(".chaquopy-staging-") })
            assertEquals("旧 stamp 必须原样保留", "111", File(baseDir, "chaquopy-ext/.stamp").readText().trim())
            assertEquals("旧 chaquopy 不能被提前删坏", "old-stdlib", File(baseDir, "chaquopy/stdlib-common.imy").readText())
            assertEquals("旧 ext/site 不能被删坏", "old-site-data", File(baseDir, "chaquopy-ext/site/old-keep.txt").readText())
            assertFalse("半成品新包不能写进正式 ext", File(baseDir, "chaquopy-ext/site/sitepkg").exists())

            // 下一次完整执行成功，原子替换并写好新 stamp
            val openCount2 = AtomicInteger(0)
            assertTrue(prepareRuntimeInto(baseDir, 222L, SyntheticAssets.create(assets, openCount2)))
            assertEquals("222", File(baseDir, "chaquopy-ext/.stamp").readText().trim())
            assertEquals("stdlib-common-v2", File(baseDir, "chaquopy/stdlib-common.imy").readText())
            assertTrue(File(baseDir, "chaquopy-ext/site/sitepkg/entry0.txt").isFile)
            assertTrue(File(baseDir, "chaquopy-ext/stdlib-native/nativepkg/entry9.txt").isFile)
            assertFalse(baseDir.listFiles().orEmpty().any { it.name.startsWith(".chaquopy-staging-") })

            // 再次同版本调用走快路径，不再打开资产
            val openCount3 = AtomicInteger(0)
            assertTrue(prepareRuntimeInto(baseDir, 222L, SyntheticAssets.create(assets, openCount3)))
            assertEquals(0, openCount3.get())
        }
    }

    @Test
    fun `debug workspace two layer check rejects dotdot escape and symlinks even if syntax accepts them`() {
        val base = File(temporary.root, "ws-boundary").apply { mkdirs() }
        val wsRoot = File(base, "ws").apply { mkdirs() }
        val projA = File(wsRoot, "proj-a").apply { mkdirs() }
        val escape = File(base, "escape").apply { mkdirs() }
        val dotDot = "${wsRoot.path}/../escape"

        // 第一层语法检查放行 /../escape（无控制字符、长度>=2、以 / 开头），第二层真实目录检查必须拒绝。
        val parsed = PythonService.parseWorkerRequest(12345, "tok", "python-debug", "k", dotDot)
        assertNotNull(parsed)
        assertTrue(PythonService.isValidWorkerLaunch(parsed!!))
        assertFalse(PythonHost.isDirectChildDirectory(wsRoot, dotDot))
        assertTrue(PythonHost.isDirectChildDirectory(wsRoot, projA.path))
        assertFalse(PythonHost.isDirectChildDirectory(wsRoot, File(projA, "sub").apply { mkdirs() }.path))
        assertFalse(PythonHost.isDirectChildDirectory(wsRoot, File(wsRoot, "missing").path))

        val link = File(wsRoot, "link-to-proj")
        Files.createSymbolicLink(link.toPath(), projA.toPath())
        assertFalse(PythonHost.isDirectChildDirectory(wsRoot, link.path))
        assertEquals(escape.canonicalFile, File(dotDot).canonicalFile)
    }

    @Test
    fun `PythonWorkerState Starting and Failed have no port or token accessors while Ready has both`() {
        for (cls in listOf(PythonWorkerState.Starting::class.java, PythonWorkerState.Failed::class.java)) {
            assertFalse(cls.methods.any { it.name == "getPort" || it.name == "getToken" || it.name == "getBrowserPort" })
        }
        val r = PythonWorkerState.Ready("python", 12345, "tok", 777)
        assertEquals(12345, r.port)
        assertEquals("tok", r.token)
    }
}
