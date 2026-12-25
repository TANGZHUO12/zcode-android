package com.tangzhuo.zcode.engine

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FilterInputStream
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.LinkOption
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * P0-7 安装线正向回归（全部走真实 `bash` + `xz` + `tar` 外部解压链或真实 [ExternalExtractRunner]，不注入假 extract）：
 *  1. GDB：坏标记/软链标记/缺锚点假完整、staging 就位、harden 与 marker、取消与失败保留旧版本、NOFOLLOW 清理；
 *  2. glibc：单层 staging、expected 文件数（含命中标记时）、harden+marker 在 staging 内、失败保留旧好目录；
 *  3. ExternalExtractRunner：processFactory 真正生效、取消/停止回收 bash 及 xz/tar 孙进程后再返回。
 *
 * 开发机（macOS）没有自带 xz CLI，测试在临时 binDir 放经 python3 lzma 流式解压的 `xz` 脚本，配真 `/bin/bash` 与 `/usr/bin/tar`；
 * 生产 Android 上仍是 files/bin 里的 ELF `xz` 与系统 `tar`，走同一条 `xz -dc | tar -xf - -C` 管线。
 */
class P07InstallStagingRegressionTest {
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
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
        while (true) {
            if (cond()) return true
            val leftMs = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
            if (leftMs <= 0) return cond()
            CountDownLatch(1).await(minOf(10L, leftMs), TimeUnit.MILLISECONDS)
        }
    }

    private fun isPlainReg(file: File): Boolean =
        Files.isRegularFile(file.toPath(), LinkOption.NOFOLLOW_LINKS)

    private fun pidOfProcess(p: Process): Int {
        runCatching {
            (Process::class.java.getMethod("pid").invoke(p) as? Number)?.toInt()?.let { if (it > 0) return it }
        }
        var cls: Class<*>? = p.javaClass
        while (cls != null) {
            val c = cls
            val f = runCatching { c.getDeclaredField("pid") }.getOrNull()
            if (f != null) {
                runCatching {
                    f.isAccessible = true
                    (f.get(p) as? Number)?.toInt()?.let { if (it > 0) return it }
                }
            }
            cls = c.superclass
        }
        return -1
    }

    /** 经宿主机 ps 判进程是否仍在运行（zombie 不算运行中）；不依赖 Android 单测类路径裁剪的 ProcessHandle。 */
    private fun isPidRunning(pid: Int): Boolean {
        if (pid <= 0) return false
        return runCatching {
            val p = ProcessBuilder("/bin/ps", "-o", "stat=", "-p", pid.toString()).redirectErrorStream(true).start()
            val out = p.inputStream.readBytes().toString(Charsets.UTF_8).trim()
            p.waitFor(5, TimeUnit.SECONDS)
            out.isNotEmpty() && !out.startsWith("Z")
        }.getOrDefault(false)
    }

    private fun killPidQuietly(pid: Int) {
        if (pid <= 0) return
        runCatching {
            val p = ProcessBuilder("/bin/kill", "-9", pid.toString()).redirectErrorStream(true).start()
            p.inputStream.readBytes()
            p.waitFor(3, TimeUnit.SECONDS)
        }
    }

    /** 用宿主机 ps 的 ppid 关系 BFS 出 rootPid 的全部子孙 PID。 */
    private fun descendantsOfPid(rootPid: Int): List<Int> {
        if (rootPid <= 0) return emptyList()
        val pairs = runCatching {
            val p = ProcessBuilder("/bin/ps", "-axo", "pid=,ppid=").redirectErrorStream(true).start()
            val text = p.inputStream.readBytes().toString(Charsets.UTF_8)
            p.waitFor(5, TimeUnit.SECONDS)
            text.lineSequence().mapNotNull { line ->
                val parts = line.trim().split(WHITESPACE).filter { it.isNotEmpty() }
                if (parts.size < 2) null else {
                    val pid = parts[0].toIntOrNull()
                    val ppid = parts[1].toIntOrNull()
                    if (pid != null && ppid != null) pid to ppid else null
                }
            }.toList()
        }.getOrDefault(emptyList())
        val byParent = pairs.groupBy({ it.second }, { it.first })
        val out = ArrayList<Int>()
        val queue = ArrayDeque<Int>()
        queue.add(rootPid)
        val seen = HashSet<Int>()
        seen.add(rootPid)
        while (queue.isNotEmpty()) {
            val cur = queue.removeFirst()
            for (child in byParent[cur].orEmpty()) {
                if (seen.add(child)) {
                    out.add(child)
                    queue.add(child)
                }
            }
        }
        return out
    }

    private fun descendantsOf(p: Process): List<Int> = descendantsOfPid(pidOfProcess(p))

    private companion object {
        val WHITESPACE = Regex("\\s+")
    }

    /** 在临时目录造可供生产 runTarXz 使用的 bash / xz / tar 入口（PATH 形如 binDir:/system/bin:...，所以工具都在 binDir 里给齐）。 */
    private fun makeBinDir(): File {
        val bin = File(temporary.root, "bin-${UUID.randomUUID()}").apply { mkdirs() }
        for ((name, target) in listOf("bash" to "/bin/bash", "tar" to "/usr/bin/tar")) {
            val link = File(bin, name)
            Files.createSymbolicLink(link.toPath(), File(target).toPath())
        }
        val xz = File(bin, "xz")
        xz.writeText(
            """#!/usr/bin/python3
import sys, lzma
d = lzma.LZMADecompressor()
i = sys.stdin.buffer
o = sys.stdout.buffer
try:
    while not d.eof:
        raw = i.read(65536)
        if not raw:
            if not d.eof:
                sys.stderr.write("unexpected end of xz stream")
                sys.exit(3)
            break
        chunk = raw
        while True:
            out = d.decompress(chunk)
            if out:
                o.write(out)
                o.flush()
            if d.needs_input or d.eof:
                break
            chunk = b""
    o.flush()
except BrokenPipeError:
    sys.exit(141)
except Exception as e:
    sys.stderr.write(str(e))
    sys.exit(2)
""",
        )
        assertTrue("xz 测试入口必须可执行", xz.setExecutable(true, false) || xz.canExecute())
        assertTrue(xz.canExecute())
        return bin
    }

    // ── 纯 Kotlin USTAR + python lzma 压成真实 tar.xz ──────────────────────

    private data class TarItem(
        val name: String,
        val type: Char = '0',
        val data: ByteArray = ByteArray(0),
        val mode: Int = 420,
        val linkTarget: String = "",
    )

    private fun regular(name: String, text: String = "// $name\n", mode: Int = 493) =
        TarItem(name, '0', text.toByteArray(Charsets.UTF_8), mode)

    private fun ustarBytes(items: List<TarItem>): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        fun writeAscii(field: ByteArray, offset: Int, text: String, max: Int) {
            val b = text.toByteArray(Charsets.UTF_8)
            require(b.size <= max) { "USTAR field too long: $text (${b.size} > $max)" }
            System.arraycopy(b, 0, field, offset, b.size)
        }
        for (item in items) {
            val header = ByteArray(512)
            val name = if (item.type == '5') item.name.trimEnd('/') + "/" else item.name
            writeAscii(header, 0, name, 100)
            writeAscii(header, 100, octal(item.mode.toLong(), 7), 8)
            writeAscii(header, 108, octal(0L, 7), 8)
            writeAscii(header, 116, octal(0L, 7), 8)
            val size = if (item.type == '0') item.data.size.toLong() else 0L
            writeAscii(header, 124, octal(size, 11), 12)
            writeAscii(header, 136, octal(0L, 11), 12)
            for (i in 148 until 156) header[i] = 0x20
            header[156] = item.type.code.toByte()
            if (item.type == '2') writeAscii(header, 157, item.linkTarget, 100)
            writeAscii(header, 257, "ustar", 6)
            writeAscii(header, 263, "00", 2)
            val sum = header.sumOf { (it.toInt() and 0xFF).toLong() }
            val chk = ("%06o".format(sum)).toByteArray(Charsets.US_ASCII)
            System.arraycopy(chk, 0, header, 148, 6)
            header[154] = 0
            header[155] = 0x20
            out.write(header)
            if (item.type == '0' && size > 0) {
                out.write(item.data)
                val pad = (512 - (size % 512)).toInt() % 512
                if (pad > 0) out.write(ByteArray(pad))
            }
        }
        out.write(ByteArray(1024))
        return out.toByteArray()
    }

    private fun octal(value: Long, digits: Int): String =
        value.toString(8).padStart(digits, '0')

    private fun compressTarXz(items: List<TarItem>): ByteArray = xzCompress(ustarBytes(items))

    private fun xzCompress(tarBytes: ByteArray): ByteArray {
        val inF = Files.createTempFile("zc-p07-fixture-", ".tar").toFile()
        val outF = File(inF.parentFile, inF.nameWithoutExtension + ".tar.xz")
        val logF = File(inF.parentFile, inF.nameWithoutExtension + ".log")
        try {
            inF.writeBytes(tarBytes)
            val pb = ProcessBuilder(
                "/usr/bin/python3", "-I", "-c",
                "import sys,lzma;open(sys.argv[2],'wb').write(lzma.compress(open(sys.argv[1],'rb').read()))",
                inF.path, outF.path,
            ).redirectErrorStream(true)
            pb.redirectOutput(logF)
            val p = pb.start()
            if (!p.waitFor(20, TimeUnit.SECONDS)) {
                p.destroyForcibly()
                throw AssertionError("python lzma 压缩超时")
            }
            if (p.exitValue() != 0) throw AssertionError("python lzma 压缩失败：${logF.readText()}")
            return outF.readBytes()
        } finally {
            inF.delete()
            outF.delete()
            logF.delete()
        }
    }

    private fun gdbItems(extraPayloadBytes: Int = 0): List<TarItem> {
        val list = mutableListOf(
            regular("share/gdb/syscalls/aarch64-linux.xml", "<syscalls>arm64</syscalls>\n"),
            regular("share/gdb/syscalls/gdb-syscalls.dtd", "<!-- dtd -->\n"),
            regular("lib/libthread_db.so.1", "fake-thread-db-so"),
            regular("extra/keep.txt", "keep-me"),
        )
        if (extraPayloadBytes > 0) {
            val random = java.util.Random(20261224L)
            var remaining = extraPayloadBytes
            var index = 0
            while (remaining > 0) {
                val n = minOf(64 * 1024, remaining)
                val bytes = ByteArray(n)
                random.nextBytes(bytes)
                list.add(TarItem("data/blob_${index.toString().padStart(3, '0')}.bin", '0', bytes, 420))
                remaining -= n
                index++
            }
        }
        return list
    }

    private val gdbAnchors = listOf(
        "share/gdb/syscalls/aarch64-linux.xml",
        "share/gdb/syscalls/gdb-syscalls.dtd",
        "lib/libthread_db.so.1",
    )

    private fun assertGdbReady(home: File, expectedVersion: String) {
        assertTrue("GDB home 目录必须存在", home.isDirectory)
        val marker = File(home, ".installed")
        assertTrue("GDB .installed 必须是非软链普通文件", isPlainReg(marker) && !Files.isSymbolicLink(marker.toPath()))
        assertEquals(expectedVersion, marker.readText())
        for (rel in gdbAnchors) {
            assertTrue("GDB 锚点必须存在且非软链：$rel", isPlainReg(File(home, rel)))
        }
        assertEquals(home.path, File(home.parentFile!!.parentFile, "run/gdb-home").readText().trim())
    }

    private fun stagingDirs(root: File): List<File> =
        root.listFiles()?.filter { it.name.startsWith(".staging-") } ?: emptyList()

    // ── 3) ExternalExtractRunner：processFactory 与孙进程回收 ──────────────

    @Test
    fun `ExternalExtractRunner invokes processFactory and runs the Process it returns`() {
        val dest = File(temporary.root, "pf-out.bin")
        val factoryCalls = AtomicInteger(0)
        val returned = AtomicReference<Process?>(null)
        val observed = AtomicReference<Process?>(null)
        val seenCommand = AtomicReference<List<String>?>(null)

        val ok = ExternalExtractRunner.runManagedProcess(
            command = listOf("/bin/sh", "-c", "cat > \"\$1\"", "pf", dest.path),
            envPath = null,
            logFile = File(temporary.root, "pf.log"),
            openInput = { ByteArrayInputStream("factory-payload".toByteArray()) },
            processFactory = { pb ->
                factoryCalls.incrementAndGet()
                seenCommand.set(pb.command())
                pb.start().also { returned.set(it) }
            },
            onProcessStarted = { observed.set(it) },
        )
        assertTrue(ok)
        assertEquals("processFactory 必须真正被调用来起进程", 1, factoryCalls.get())
        assertEquals("/bin/sh", seenCommand.get()?.first())
        assertTrue("runManagedProcess 必须登记并使用 processFactory 返回的 Process 实例", observed.get() === returned.get())
        assertEquals("factory-payload", dest.readText())
        assertEquals(0, ExternalExtractRunner.activeCount())
    }

    @Test
    fun `ExternalExtractRunner cancel reaps bash and grandchild that ignores pipes before returning`() {
        val pidFile = File(temporary.root, "grandchild.pid")
        val bashRef = AtomicReference<Process?>(null)
        val grandPid = AtomicInteger(-1)
        try {
            val ok = ExternalExtractRunner.runManagedProcess(
                command = listOf("/bin/bash", "-c", "sleep 30 & echo ${'$'}! > ${'$'}1; wait", "gc", pidFile.path),
                envPath = null,
                logFile = File(temporary.root, "gc.log"),
                openInput = null,
                shouldAbort = {
                    pidFile.isFile && runCatching { pidFile.readText().trim().toIntOrNull() != null }.getOrDefault(false)
                },
                onProcessStarted = { bashRef.set(it) },
            )
            val pid = pidFile.readText().trim().toInt()
            grandPid.set(pid)
            assertFalse("shouldAbort 触发时必须返回 false", ok)
            assertFalse("直接子进程 bash 必须已退出", bashRef.get()?.isAlive == true)
            assertFalse("不读管道也不写管道的孙进程 sleep 也必须在 runManagedProcess 返回前被杀掉（pid=$pid）", isPidRunning(pid))
            assertEquals("active 表在返回时必须已清空", 0, ExternalExtractRunner.activeCount())
        } finally {
            // 断言失败（旧实现漏杀）时也兜底清理测试 30 秒 sleep，不污染宿主机。
            runCatching { pidFile.takeIf { it.isFile }?.readText()?.trim()?.toIntOrNull() }.getOrNull()?.let { killPidQuietly(it) }
            ExternalExtractRunner.stopAll()
        }
    }

    @Test
    fun `runTarXz real pipeline aborts at 25 and 75 percent reaps xz and tar before return and recovers`() {
        val bin = makeBinDir()
        // ~1.5MB 不可压缩随机负载 -> 约 24 个 64KB 输入块，25%/75% 都落在解压进行中。
        val items = (0 until 24).map { i ->
            val bytes = ByteArray(64 * 1024)
            java.util.Random(9000L + i).nextBytes(bytes)
            TarItem("blob/f_${i.toString().padStart(2, '0')}.bin", '0', bytes, 420)
        }
        val archive = compressTarXz(items)
        val totalChunks = (archive.size + 65535) / 65536

        for ((label, fraction) in listOf("25" to 0.25, "75" to 0.75)) {
            val staging = File(temporary.root, "rt-stage-$label").apply { mkdirs() }
            val abortChunk = (totalChunks * fraction).toInt().coerceIn(3, totalChunks - 2)
            val chunks = AtomicInteger(0)
            val factoryCalls = AtomicInteger(0)
            val bashRef = AtomicReference<Process?>(null)
            val pipelinePids = ConcurrentHashMap.newKeySet<Int>()
            try {
                val ok = ExternalExtractRunner.runTarXz(
                    binDir = bin,
                    logFile = File(temporary.root, "rt-$label.log"),
                    destDir = staging,
                    openInput = { ByteArrayInputStream(archive) },
                    label = "gdb",
                    shouldAbort = { chunks.get() >= abortChunk },
                    processFactory = { pb ->
                        factoryCalls.incrementAndGet()
                        pb.start()
                    },
                    onProcessStarted = { bashRef.set(it) },
                    beforeChunk = {
                        val c = chunks.incrementAndGet()
                        if (c in 2..(abortChunk - 1)) {
                            bashRef.get()?.let { b -> pipelinePids.addAll(descendantsOf(b)) }
                        }
                    },
                )
                assertTrue("runTarXz 必须把 processFactory 传给执行器", factoryCalls.get() >= 1)
                assertTrue("采样必须真的抓到 xz/tar 孙进程 PID，不能空集合假过", pipelinePids.size >= 2)
                assertEquals(false, ok)
                assertEquals("runTarXz 返回时 active 表必须已清空", 0, ExternalExtractRunner.activeCount())
                assertTrue("直接 bash 子进程已退出", bashRef.get()?.let { !it.isAlive } == true)
                for (pid in pipelinePids) {
                    assertFalse("runTarXz 返回时管道孙进程（xz/tar，pid=$pid）必须已退出，不能继续写目标目录", isPidRunning(pid))
                }
                assertTrue(ToolchainLinks.deleteTree(staging))
                assertFalse(staging.exists())
            } finally {
                // 断言失败后清理可能残留的旧实现孙进程（不影响上面先判的存活断言）。
                pipelinePids.forEach { killPidQuietly(it) }
            }
        }

        // 取消之后下一次完整解压恢复且字节逐文件一致。
        val recovered = File(temporary.root, "rt-recovered").apply { mkdirs() }
        assertTrue(
            ExternalExtractRunner.runTarXz(
                binDir = bin,
                logFile = File(temporary.root, "rt-recovered.log"),
                destDir = recovered,
                openInput = { ByteArrayInputStream(archive) },
                label = "gdb",
            ),
        )
        for (item in items) {
            assertArrayEquals(item.data, File(recovered, item.name).readBytes())
        }
        assertEquals(0, ExternalExtractRunner.activeCount())
    }

    // ── 1) GDB：假完整、staging、marker、锚点、取消、NOFOLLOW ──────────────

    @Test
    fun `GDB directory marker and symlink marker are fake complete and must re-extract`() {
        val bin = makeBinDir()
        val files = File(temporary.root, "gdb-files-1").apply { mkdirs() }
        val cache = File(temporary.root, "gdb-cache-1").apply { mkdirs() }
        val version = "1111222233334444"
        val bytes = compressTarXz(gdbItems())

        // A) .installed 是目录（即使锚点预置了也算假完整）
        val home = File(files, "gdb/$version").apply { mkdirs() }
        for (rel in gdbAnchors) File(home, rel).apply { parentFile?.mkdirs(); writeText("stale") }
        assertTrue(File(home, ".installed").mkdirs())
        var openCalls = 0
        val first = GdbToolchain.installInto(files, cache, version, bin, { openCalls++; ByteArrayInputStream(bytes) })
        assertNotNull(first)
        assertTrue("目录形式的 .installed 必须被替换成普通标记文件", isPlainReg(File(first!!, ".installed")))
        assertEquals(1, openCalls)
        assertGdbReady(home, version)

        // B) .installed 是指向外部普通文件的软链：不能当已安装，也不能把外部文件当标记留下
        val externalMarker = File(temporary.root, "external-marker.txt").apply { writeText("outside") }
        assertTrue(File(home, ".installed").delete())
        Files.createSymbolicLink(File(home, ".installed").toPath(), externalMarker.toPath())
        openCalls = 0
        val second = GdbToolchain.installInto(files, cache, version, bin, { openCalls++; ByteArrayInputStream(bytes) })
        assertNotNull(second)
        assertFalse("软链 .installed 不能被当作已安装保留", Files.isSymbolicLink(File(home, ".installed").toPath()))
        assertEquals("outside", externalMarker.readText())
        assertEquals(1, openCalls)
        assertGdbReady(home, version)
    }

    @Test
    fun `GDB marker hit with missing anchor re-extracts via real pipeline into staging not final dir`() {
        val bin = makeBinDir()
        val files = File(temporary.root, "gdb-files-2").apply { mkdirs() }
        val cache = File(temporary.root, "gdb-cache-2").apply { mkdirs() }
        val version = "5555666677778888"
        val home = File(files, "gdb/$version")
        val bytes = compressTarXz(gdbItems())

        var homeExistedAtOpen = true
        val first = GdbToolchain.installInto(files, cache, version, bin, {
            homeExistedAtOpen = home.exists()
            ByteArrayInputStream(bytes)
        })
        assertNotNull(first)
        assertFalse("解压必须先进 staging：打开压缩包时正式 home 不应已建好空壳/半成品目录", homeExistedAtOpen)
        assertGdbReady(home, version)
        assertFalse("GDB 数据文件解压后必须只读", File(home, gdbAnchors[0]).canWrite())

        // 有标记但删掉一个锚点 -> 假完整，必须重新走真实解压恢复
        val victim = File(home, "lib/libthread_db.so.1")
        assertTrue(victim.delete())
        var openCalls = 0
        val second = GdbToolchain.installInto(files, cache, version, bin, { openCalls++; ByteArrayInputStream(bytes) })
        assertNotNull(second)
        assertEquals("锚点缺失时必须真的重开压缩包重解", 1, openCalls)
        assertTrue("缺失锚点必须恢复", isPlainReg(victim))
        assertGdbReady(home, version)
        assertTrue(stagingDirs(File(files, "gdb")).isEmpty())
    }

    @Test
    fun `GDB cancelCheck and stopAll abort real extract without touching old version and recover next run`() {
        val bin = makeBinDir()
        val files = File(temporary.root, "gdb-files-3").apply { mkdirs() }
        val cache = File(temporary.root, "gdb-cache-3").apply { mkdirs() }
        val v1 = "aaaaaaaaaaaaaaaa"
        val v2 = "bbbbbbbbbbbbbbbb"
        val root = File(files, "gdb")
        val oldBytes = compressTarXz(gdbItems())
        val oldHome = GdbToolchain.installInto(files, cache, v1, bin, { ByteArrayInputStream(oldBytes) })!!
        assertGdbReady(oldHome, v1)
        val oldAnchorSnapshot = gdbAnchors.associateWith { File(oldHome, it).readBytes() }

        val bigBytes = compressTarXz(gdbItems(extraPayloadBytes = 1024 * 1024))
        val totalReads = (bigBytes.size + 65535) / 65536

        for (fraction in listOf(0.25, 0.75)) {
            val cancelFlag = AtomicBoolean(false)
            val reads = AtomicInteger(0)
            val abortRead = (totalReads * fraction).toInt().coerceIn(2, totalReads - 1)
            val source = object : FilterInputStream(ByteArrayInputStream(bigBytes)) {
                override fun read(b: ByteArray, off: Int, len: Int): Int {
                    val n = super.read(b, off, len)
                    if (n > 0 && reads.incrementAndGet() >= abortRead) cancelFlag.set(true)
                    return n
                }
            }
            val result = GdbToolchain.installInto(
                files, cache, v2, bin,
                openArchive = { source },
                cancelCheck = { cancelFlag.get() },
            )
            assertNull("解压 $fraction 取消后必须返回 null（不能发布假完成）", result)
            assertFalse("取消后正式目标目录 $v2 不能出现", File(root, v2).exists())
            assertTrue("取消后 staging 必须清干净", stagingDirs(root).isEmpty())
            assertTrue("旧版本目录必须原样保留", oldHome.isDirectory)
            for ((rel, snap) in oldAnchorSnapshot) {
                assertArrayEquals("旧版本文件不得被改动：$rel", snap, File(oldHome, rel).readBytes())
            }
            assertEquals("取消后外部解压表在返回时清空", 0, ExternalExtractRunner.activeCount())
        }

        // stopAll（对应 EngineService.stop / 服务停止）也必须中止在途 GDB 安装，下次能恢复。
        val extractEntered = CountDownLatch(1)
        val releaseStream = CountDownLatch(1)
        val stopResult = AtomicReference<File?>(null)
        val v3 = "cccccccccccccccc"
        val worker = Thread({
            val blocking = object : FilterInputStream(ByteArrayInputStream(bigBytes)) {
                private var fedChunks = 0
                override fun read(b: ByteArray, off: Int, len: Int): Int {
                    if (fedChunks >= 2 && !releaseStream.await(10, TimeUnit.SECONDS)) return -1
                    val n = super.read(b, off, len)
                    if (fedChunks >= 1) extractEntered.countDown()
                    fedChunks++
                    return n
                }
            }
            stopResult.set(GdbToolchain.installInto(files, cache, v3, bin, { blocking }))
        }, "gdb-stopall-test")
        worker.start()
        assertTrue(extractEntered.await(5, TimeUnit.SECONDS))
        ExternalExtractRunner.stopAll()
        releaseStream.countDown()
        worker.join(8_000)
        assertFalse("stopAll 后 GDB 安装线程必须结束", worker.isAlive)
        assertNull(stopResult.get())
        assertFalse(File(root, v3).exists())
        assertTrue(stagingDirs(root).isEmpty())
        assertEquals(0, ExternalExtractRunner.activeCount())

        // 下一次正常安装恢复成功，并且清理旧版本目录只在成功后做。
        val recovered = GdbToolchain.installInto(files, cache, v2, bin, { ByteArrayInputStream(bigBytes) })
        assertNotNull(recovered)
        assertGdbReady(recovered!!, v2)
        assertFalse("新版本成功就位后才清理别的版本目录", File(root, v1).exists())
        assertTrue(stagingDirs(root).isEmpty())
    }

    @Test
    fun `GDB failed extract bad marker write and symlinks never destroy old dir or external targets`() {
        val bin = makeBinDir()
        val files = File(temporary.root, "gdb-files-4").apply { mkdirs() }
        val cache = File(temporary.root, "gdb-cache-4").apply { mkdirs() }
        val version = "9999000011112222"
        val root = File(files, "gdb")
        val home = File(root, version)
        val goodBytes = compressTarXz(gdbItems())

        // 预置一个旧的好目录，里面放一个指向外部目录的软链；删标记触发重装。
        val outsideDir = File(temporary.root, "outside-gdb-keep").apply { mkdirs() }
        val sentinel = File(outsideDir, "sentinel.txt").apply { writeText("do-not-delete-me") }
        home.mkdirs()
        File(home, "partial-old.txt").writeText("old-partial")
        Files.createSymbolicLink(File(home, "escape-link").toPath(), outsideDir.toPath())

        val installed = GdbToolchain.installInto(files, cache, version, bin, { ByteArrayInputStream(goodBytes) })
        assertNotNull(installed)
        assertTrue("旧目录里的软链指向的外部目录文件绝不能被 deleteRecursively 删掉", sentinel.isFile)
        assertEquals("do-not-delete-me", sentinel.readText())
        assertTrue("旧软链本身已被原子替换清掉", !File(home, "escape-link").exists() && !Files.isSymbolicLink(File(home, "escape-link").toPath()))

        // 截断 tar.xz 导致真实 xz/tar 解压失败：旧好 home 必须完整保留。
        assertTrue(File(home, ".installed").delete())
        val keepXml = File(home, gdbAnchors[0]).readBytes()
        val failedResult = GdbToolchain.installInto(
            files, cache, version, bin,
            openArchive = { ByteArrayInputStream(goodBytes.copyOf(goodBytes.size * 2 / 5)) },
        )
        assertNull(failedResult)
        assertTrue("解压失败时旧 home 不能被提前删掉", home.isDirectory)
        assertArrayEquals(keepXml, File(home, gdbAnchors[0]).readBytes())
        assertTrue(stagingDirs(root).isEmpty())

        // tar 包内自带 .installed/ 目录导致 staging 里 marker 写失败：返回 null 不抛异常、不发布坏目录。
        val versionBadMarker = "3333444455556666"
        val badMarkerBytes = compressTarXz(gdbItems() + TarItem(".installed", '5'))
        val badResult = runCatching {
            GdbToolchain.installInto(files, cache, versionBadMarker, bin, { ByteArrayInputStream(badMarkerBytes) })
        }
        assertTrue("marker 写失败必须捕获返回 null，不能向外抛 FileNotFoundException：${badResult.exceptionOrNull()}", badResult.isSuccess)
        assertNull(badResult.getOrNull())
        assertFalse(File(root, versionBadMarker).exists())
        assertTrue(stagingDirs(root).isEmpty())
    }

    // ── 2) glibc：单层 staging、expected 文件数、harden+marker 在 staging 内 ──

    /**
     * [physicalCount] 表示解包后的物理普通文件数（CASE_PAIR 在 macOS 默认大小写不敏感 APFS 上共享同一个 inode，算 3 个物理文件；
     * 在 Android/大小写敏感文件系统上算 4 个物理文件），保证 `selfCheck().files` 在两种文件系统上都精确等于目标数。
     */
    private fun glibcItems(physicalCount: Int, extra: List<TarItem> = emptyList()): List<TarItem> {
        val required = listOf(
            "stdio.h",
            "aarch64-linux-gnu/asm/errno.h",
            "linux/netfilter/xt_CONNMARK.h",
            "linux/netfilter/xt_connmark.h",
        )
        val physicalRequired = if (caseInsensitiveFs) 3 else 4
        val list = ArrayList<TarItem>()
        for (rel in required) list.add(regular(rel, "// $rel\n", mode = 493))
        val extrasNeeded = (physicalCount - physicalRequired).coerceAtLeast(0)
        for (i in 0 until extrasNeeded) {
            list.add(regular("usr/include/extra/h_${i.toString().padStart(4, '0')}.h", "// h$i\n", mode = 493))
        }
        list.addAll(extra)
        return list
    }

    private val caseInsensitiveFs: Boolean by lazy {
        val dir = Files.createTempDirectory("zc-case-probe").toFile()
        try {
            val upper = File(dir, "CaseProbeZ.h").apply { writeText("a") }
            val lower = File(dir, "caseprobez.h")
            lower.exists() && runCatching { Files.isSameFile(upper.toPath(), lower.toPath()) }.getOrDefault(false)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `glibc real pipeline enforces expected file count on fresh install and cache hit and hardens in staging`() {
        val bin = makeBinDir()
        val engineDir = File(temporary.root, "glibc-real-1").apply { mkdirs() }
        val cacheDir = File(temporary.root, "glibc-cache-1").apply { mkdirs() }
        // 231 对应 manifest EXPECTED_FILES = 1355。
        val fullBytes = compressTarXz(glibcItems(1355))
        val shortBytes = compressTarXz(glibcItems(1354))
        val archive = GlibcInclude.archive(engineDir, "231")

        // 1) 全新安装：4 个锚点全在、无软链，但总文件数 1354 != 1355 -> 必须失败，不能写标记/发布。
        archive.parentFile?.mkdirs()
        archive.writeBytes(shortBytes)
        val shortResults = GlibcInclude.installInto(engineDir, bin, cacheDir)
        assertFalse("文件数不符合 expected（1354 != 1355）时不能报成功", shortResults["231"] == true)
        assertFalse("自检不过不能写 .installed 标记", GlibcInclude.marker(engineDir, "231").isFile)
        assertFalse("自检不过的树不能发布到正式目录", GlibcInclude.suiteDir(engineDir, "231").exists())

        // 2) 换成完整 1355 包：成功安装，文件已去执行位并只读，无 staging 残留。
        archive.writeBytes(fullBytes)
        val fullResults = GlibcInclude.installInto(engineDir, bin, cacheDir)
        assertTrue(fullResults["231"] == true)
        val dir = GlibcInclude.suiteDir(engineDir, "231")
        assertTrue(isPlainReg(GlibcInclude.marker(engineDir, "231")))
        assertEquals(1355, GlibcInclude.selfCheck(dir).files)
        assertTrue(GlibcInclude.selfCheck(dir).problems.isEmpty())
        assertFalse("harden 必须去掉 tar 带来的可执行位", File(dir, "stdio.h").canExecute())
        assertFalse("harden 必须把文件设为只读", File(dir, "stdio.h").canWrite())
        assertTrue(stagingDirs(GlibcInclude.root(engineDir)).isEmpty())

        // 3) 命中标记但删掉 1 个非关键头（1354 != 1355）：缓存命中也必须按 expected 判假完整并重解恢复。
        val victim = File(dir, "usr/include/extra/h_0001.h")
        assertTrue(victim.isFile)
        assertTrue(victim.delete())
        val recoverResults = GlibcInclude.installInto(engineDir, bin, cacheDir)
        assertTrue("缓存命中发现文件数不符应重解完整 archive 并恢复", recoverResults["231"] == true)
        assertTrue("缺失的非关键头必须被重解补回", isPlainReg(victim))
        assertEquals(1355, GlibcInclude.selfCheck(dir).files)
        assertTrue(stagingDirs(GlibcInclude.root(engineDir)).isEmpty())
    }

    @Test
    fun `glibc failed rebuild preserves previous installed directory and marker failure stays in staging`() {
        val bin = makeBinDir()
        val engineDir = File(temporary.root, "glibc-real-2").apply { mkdirs() }
        val cacheDir = File(temporary.root, "glibc-cache-2").apply { mkdirs() }
        val fullBytes = compressTarXz(glibcItems(1355))
        val archive = GlibcInclude.archive(engineDir, "231")
        archive.parentFile?.mkdirs()
        archive.writeBytes(fullBytes)

        assertTrue(GlibcInclude.installInto(engineDir, bin, cacheDir)["231"] == true)
        val dir = GlibcInclude.suiteDir(engineDir, "231")
        val keepA = File(dir, "usr/include/extra/h_0000.h").readBytes()
        val keepB = File(dir, "usr/include/extra/h_1350.h").readBytes()

        // A) 删掉旧 marker 触发重装，新 archive 损坏（截断）：旧好目录必须完整保留，不能先删后解。
        assertTrue(GlibcInclude.marker(engineDir, "231").delete())
        archive.writeBytes(fullBytes.copyOf(fullBytes.size / 3))
        val failResults = GlibcInclude.installInto(engineDir, bin, cacheDir)
        assertFalse(failResults["231"] == true)
        assertTrue("失败重装绝不能先删旧好目录", dir.isDirectory)
        assertArrayEquals(keepA, File(dir, "usr/include/extra/h_0000.h").readBytes())
        assertArrayEquals(keepB, File(dir, "usr/include/extra/h_1350.h").readBytes())
        assertTrue(stagingDirs(GlibcInclude.root(engineDir)).isEmpty())

        // B) 新 archive 含 .installed/ 目录（staging 内写 marker 必失败）：同样保留旧目录、不留坏标记。
        val badMarkerArchive = compressTarXz(glibcItems(1355, listOf(TarItem(".installed", '5'))))
        archive.writeBytes(badMarkerArchive)
        val markerFail = GlibcInclude.installInto(engineDir, bin, cacheDir)
        assertFalse(markerFail["231"] == true)
        assertArrayEquals(keepA, File(dir, "usr/include/extra/h_0000.h").readBytes())
        assertArrayEquals(keepB, File(dir, "usr/include/extra/h_1350.h").readBytes())
        assertFalse("写标记失败不能把含目录标记的树发布出去", File(dir, ".installed").isDirectory)
        assertTrue(stagingDirs(GlibcInclude.root(engineDir)).isEmpty())

        // C) 恢复正常包后能完整就位（原子替换坏目录 marker 等残留）。
        archive.writeBytes(fullBytes)
        assertTrue(GlibcInclude.installInto(engineDir, bin, cacheDir)["231"] == true)
        assertTrue(isPlainReg(GlibcInclude.marker(engineDir, "231")))
        assertTrue(stagingDirs(GlibcInclude.root(engineDir)).isEmpty())
    }

    @Test
    fun `glibc real tar symlink is rejected without touching external target and suite failure is isolated`() {
        val bin = makeBinDir()
        val engineDir = File(temporary.root, "glibc-real-3").apply { mkdirs() }
        val cacheDir = File(temporary.root, "glibc-cache-3").apply { mkdirs() }
        val outside = File(temporary.root, "outside-glibc-secret.txt").apply { writeText("safe-outside") }

        val a231 = GlibcInclude.archive(engineDir, "231")
        val a241 = GlibcInclude.archive(engineDir, "241")
        a231.parentFile?.mkdirs()
        a231.writeBytes(compressTarXz(glibcItems(1355)))
        val items241 = glibcItems(1444) + TarItem("escape-link.h", '2', linkTarget = outside.path)
        a241.writeBytes(compressTarXz(items241))

        val results = GlibcInclude.installInto(engineDir, bin, cacheDir)
        assertTrue("231 好包正常安装，不受 241 失败影响", results["231"] == true)
        assertFalse("241 含软链条目必须自检拒绝", results["241"] == true)
        assertEquals("safe-outside", outside.readText())
        assertTrue(outside.canWrite())
        assertFalse(GlibcInclude.marker(engineDir, "241").exists())
        assertFalse(GlibcInclude.suiteDir(engineDir, "241").exists())
        assertTrue(GlibcInclude.marker(engineDir, "231").isFile)
        assertTrue(stagingDirs(GlibcInclude.root(engineDir)).isEmpty())
    }
}
