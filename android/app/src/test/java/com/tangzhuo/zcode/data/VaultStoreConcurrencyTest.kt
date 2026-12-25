package com.tangzhuo.zcode.data

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.security.Key
import java.security.Provider
import java.security.Security
import java.security.spec.AlgorithmParameterSpec
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.Mac
import javax.crypto.MacSpi

/** 测试专用的 HmacSHA256 代理：只在指定 worker 线程、指定 hkdf / 文件 MAC 卡点暂停，其余原样走 JDK 真实现。 */
internal object P06PositiveHookRuntime {
    const val PROVIDER_NAME = "P06PositiveLatchHmacProvider"

    @Volatile var delegateProvider: Provider? = null
    @Volatile var control: PositiveMacControl? = null
    @Volatile private var registered = false

    @Synchronized
    fun ensureRegistered() {
        if (registered) return
        val original = Mac.getInstance("HmacSHA256").provider
        delegateProvider = original
        Security.insertProviderAt(P06PositiveHookProvider(), 1)
        registered = true
    }
}

internal class PositiveMacControl(
    val vmkRef: ByteArray,
    val workerThread: Thread,
    val isWorkerThread: (Thread) -> Boolean = { it === workerThread },
    val onExtract: (ordinal: Int) -> Unit = {},
    val onFileMacDone: (ordinal: Int) -> Unit = {},
) {
    private val extractCount = AtomicInteger(0)
    private val fileMacCount = AtomicInteger(0)

    fun nextExtractOrdinal(input: ByteArray, offset: Int, len: Int): Int {
        if (!isWorkerThread(Thread.currentThread())) return 0
        if (input !== vmkRef || offset != 0 || len != input.size) return 0
        return extractCount.incrementAndGet()
    }

    fun noteFileMac(input: ByteArray, offset: Int, len: Int): Int {
        if (!isWorkerThread(Thread.currentThread()) || len < 12) return 0
        if (String(input, offset, 12, StandardCharsets.UTF_8) != "zcode-vault\n") return 0
        return fileMacCount.incrementAndGet()
    }
}

class P06PositiveMacSpi : MacSpi() {
    private val originalProvider: Provider = P06PositiveHookRuntime.delegateProvider
        ?: throw IllegalStateException("original provider not initialized")
    private val delegate: Mac = Mac.getInstance("HmacSHA256", originalProvider)
    private var fileMacOrdinal: Int = 0

    override fun engineGetMacLength(): Int = delegate.macLength

    override fun engineInit(key: Key, params: AlgorithmParameterSpec?) {
        fileMacOrdinal = 0
        if (params == null) delegate.init(key) else delegate.init(key, params)
    }

    override fun engineUpdate(b: Byte) {
        delegate.update(b)
    }

    override fun engineUpdate(input: ByteArray, offset: Int, len: Int) {
        val control = P06PositiveHookRuntime.control
        if (control != null) {
            val ex = control.nextExtractOrdinal(input, offset, len)
            if (ex > 0) control.onExtract(ex)
            val fm = control.noteFileMac(input, offset, len)
            if (fm != 0) fileMacOrdinal = fm
        }
        delegate.update(input, offset, len)
    }

    override fun engineUpdate(input: ByteBuffer) {
        delegate.update(input)
    }

    override fun engineDoFinal(): ByteArray {
        val result = delegate.doFinal()
        val control = P06PositiveHookRuntime.control
        if (control != null && fileMacOrdinal != 0) {
            val ordinal = fileMacOrdinal
            fileMacOrdinal = 0
            control.onFileMacDone(ordinal)
        }
        return result
    }

    override fun engineReset() {
        fileMacOrdinal = 0
        delegate.reset()
    }
}

class P06PositiveHookProvider : Provider(P06PositiveHookRuntime.PROVIDER_NAME, 1.0, "P0-6 positive latch HmacSHA256 provider") {
    init {
        put("Mac.HmacSHA256", P06PositiveMacSpi::class.java.name)
    }
}

/**
 * P0-6 正向 oracle（真实 JCE + latch）：
 * close 与 put/update/delete 交错时，close 要么先拿到 store.locked（后续写全部抛 VaultClosedError、文件逐字节不变），
 * 要么等已进锁的写入完整落盘后再清零 VMK（文件完整、原密码可解、HMAC 正确）。两种交错都不出现半截文件或坏 MAC。
 */
class VaultStoreConcurrencyTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val pin = "246810"
    private val deviceKey = RawVaultDeviceKey(ByteArray(32) { (0x31 + it).toByte() })
    private val kdf = VaultKdf(alg = "pbkdf2-sha256", iterations = 1_000, dkLen = 32)
    private val sessions = ConcurrentLinkedQueue<VaultStore.VaultSession>()
    private val vmkField = VaultStore.VaultSession::class.java.getDeclaredField("vmk").apply { isAccessible = true }

    @Before
    fun registerHook() {
        P06PositiveHookRuntime.control = null
        P06PositiveHookRuntime.ensureRegistered()
        assertEquals(P06PositiveHookRuntime.PROVIDER_NAME, Mac.getInstance("HmacSHA256").provider.name)
    }

    @After
    fun cleanUp() {
        P06PositiveHookRuntime.control = null
        sessions.forEach { runCatching { it.close() } }
        sessions.clear()
    }

    private fun vmkOf(session: VaultStore.VaultSession): ByteArray = vmkField.get(session) as ByteArray

    private fun assertVmkZeroed(session: VaultStore.VaultSession) {
        assertTrue("close 返回后 VMK 必须全零", vmkOf(session).all { it == 0.toByte() })
    }

    private fun newStore(name: String): VaultStore = VaultStore(File(temporary.root, "$name/${VaultStore.FILE_NAME}"))

    private fun assertClosedOpsRejectWithoutWriting(store: VaultStore, session: VaultStore.VaultSession) {
        val bytesBefore = Files.readAllBytes(store.file.toPath())
        val ops: List<() -> Any?> = listOf(
            { session.list() },
            { session.item("missing") },
            { session.reveal("missing") },
            { session.put(VaultPutInput(name = "x", secret = "y")) },
            { session.update("missing", VaultPutInput(name = "x", secret = "y")) },
            { session.delete("missing") },
            { session.vaultSnapshot() },
        )
        for (op in ops) {
            try {
                op()
                fail("close 后所有操作都必须拒绝")
            } catch (expected: VaultClosedError) {
                // 专用错误类型
            }
        }
        assertArrayEquals("close 后拒绝操作绝不写盘", bytesBefore, Files.readAllBytes(store.file.toPath()))
        assertEquals(0, store.file.parentFile!!.listFiles().orEmpty().count { it.name.endsWith(".tmp") })
    }

    private fun assertVaultIntactAndOpensWithOriginalPin(store: VaultStore) {
        val bytes = Files.readAllBytes(store.file.toPath())
        val parsed = VaultCrypto.parseVault(String(bytes, StandardCharsets.UTF_8))
        val vmk = VaultCrypto.unlockWithPassword(parsed, pin)
        try {
            VaultCrypto.verifyMac(parsed, vmk)
            for (item in parsed.items) {
                VaultCrypto.itemPayload(parsed, vmk, item.id)
            }
        } finally {
            vmk.fill(0)
        }
        val fresh = store.unlockWithPin(pin, deviceKey, 1_700_000_900_000L)
        try {
            fresh.list().forEach { fresh.reveal(it.id) }
        } finally {
            fresh.close()
        }
    }

    @Test
    fun `close first rejects all interleaved writes and leaves vault bytes unchanged`() {
        val store = newStore("close-first")
        val session = store.createAndOpen(pin, deviceKey, kdf).also { sessions += it }
        val idA = session.put(VaultPutInput(name = "A", secret = "alpha"), now = 1_700_000_001_000L).meta.id
        session.close()
        val before = Files.readAllBytes(store.file.toPath())

        val s2 = store.unlockWithPin(pin, deviceKey, 1_700_000_001_100L).also { sessions += it }
        s2.close()
        s2.close() // 重复 close 幂等
        assertVmkZeroed(s2)
        assertClosedOpsRejectWithoutWriting(store, s2)
        assertArrayEquals(before, Files.readAllBytes(store.file.toPath()))

        // 并发 20 个写请求打到已 close 会话，全部被拒，文件不变。
        val pool = java.util.concurrent.Executors.newFixedThreadPool(8)
        try {
            val futures = (1..20).map { i ->
                pool.submit<Throwable?> {
                    try {
                        s2.put(VaultPutInput(name = "race-$i", secret = "s"))
                        null
                    } catch (t: Throwable) {
                        t
                    }
                }
            }.map { it.get(5, TimeUnit.SECONDS) }
            assertTrue(futures.all { it is VaultClosedError })
        } finally {
            pool.shutdownNow()
        }
        assertArrayEquals(before, Files.readAllBytes(store.file.toPath()))
        val verify = store.unlockWithPin(pin, deviceKey)
        try {
            assertEquals(listOf("A"), verify.list().map { it.name })
            assertEquals("alpha", verify.reveal(idA))
        } finally {
            verify.close()
        }
    }

    /**
     * 卡点覆盖：reload 验签 HMAC 之后（fileMac #1）、wrapKey HKDF 派生时（extract #3，空箱时即 encryptItem 的 wrapKey）、
     * 以及最终 sign 完成之后写盘之前（fileMac #2）。
     */
    @Test
    fun `put interleaved with close at JCE latches commits whole file and zeroes vmk`() {
        val points = listOf("extract3-wrapKey", "fileMac1-afterReloadVerify", "fileMac2-afterSign")
        for (point in points) {
            val store = newStore("put-$point")
            val created = store.createAndOpen(pin, deviceKey, kdf)
            created.close()
            val s = store.unlockWithPin(pin, deviceKey).also { sessions += it }
            val vmkRef = vmkOf(s).copyOf()
            val before = Files.readAllBytes(store.file.toPath())

            val entered = CountDownLatch(1)
            val release = CountDownLatch(1)
            val fired = AtomicBoolean(false)
            val pause: () -> Unit = {
                if (fired.compareAndSet(false, true)) {
                    entered.countDown()
                    check(release.await(10, TimeUnit.SECONDS)) { "pause timeout at $point" }
                }
            }

            val worker = Thread({
                s.put(VaultPutInput(name = "A", secret = "secret-A"), now = 1_700_000_010_000L)
            }, "p06-worker-$point")
            P06PositiveHookRuntime.control = PositiveMacControl(
                vmkRef = vmkOf(s),
                workerThread = worker,
                onExtract = { ord -> if (point == "extract3-wrapKey" && ord == 3) pause() },
                onFileMacDone = { ord ->
                    if ((point == "fileMac1-afterReloadVerify" && ord == 1) || (point == "fileMac2-afterSign" && ord == 2)) pause()
                },
            )
            try {
                worker.start()
                assertTrue("worker reached $point", entered.await(10, TimeUnit.SECONDS))
                assertArrayEquals("写入尚未完成时磁盘仍是旧文件 ($point)", before, Files.readAllBytes(store.file.toPath()))

                val closeReturned = CountDownLatch(1)
                val closer = Thread({ s.close(); closeReturned.countDown() }, "p06-closer-$point")
                closer.start()
                Thread.sleep(150)
                assertFalse("close 必须等在途写入做完，不能在 $point 提前返回", closeReturned.count == 0L)
                assertFalse("close 不能在在途写入未完成时清零 vmk ($point)", vmkOf(s).all { it == 0.toByte() })

                release.countDown()
                worker.join(5_000)
                assertFalse(worker.isAlive)
                assertTrue(closeReturned.await(5, TimeUnit.SECONDS))
                closer.join(5_000)
            } finally {
                P06PositiveHookRuntime.control = null
                release.countDown()
            }
            assertVmkZeroed(s)
            val after = Files.readAllBytes(store.file.toPath())
            assertFalse("交错写应已完整落盘 ($point)", before.contentEquals(after))
            assertEquals(0, store.file.parentFile!!.listFiles().orEmpty().count { it.name.endsWith(".tmp") })
            assertVaultIntactAndOpensWithOriginalPin(store)
            assertClosedOpsRejectWithoutWriting(store, s)
            val fresh = store.unlockWithPin(pin, deviceKey)
            try {
                assertEquals(listOf("A"), fresh.list().map { it.name })
                assertEquals("secret-A", fresh.reveal(fresh.list().single().id))
            } finally {
                fresh.close()
            }
            assertArrayEquals(vmkRef, VaultCrypto.unlockWithPassword(VaultCrypto.parseVault(String(after, StandardCharsets.UTF_8)), pin))
        }
    }

    @Test
    fun `update and delete interleaved with close at commit sign are atomic and decryptable`() {
        for (op in listOf("update", "delete")) {
            val store = newStore("$op-race")
            val s = store.createAndOpen(pin, deviceKey, kdf).also { sessions += it }
            val idA = s.put(VaultPutInput(name = "A", secret = "alpha"), now = 1_700_000_001_000L).meta.id

            val entered = CountDownLatch(1)
            val release = CountDownLatch(1)
            val fired = AtomicBoolean(false)
            val worker = Thread({
                if (op == "update") {
                    s.update(idA, VaultPutInput(name = "A", secret = "alpha-v2"), now = 1_700_000_020_000L)
                } else {
                    s.delete(idA)
                }
            }, "p06-$op-worker")
            P06PositiveHookRuntime.control = PositiveMacControl(
                vmkRef = vmkOf(s),
                workerThread = worker,
                onFileMacDone = { ord ->
                    if (ord == 2 && fired.compareAndSet(false, true)) {
                        entered.countDown()
                        check(release.await(10, TimeUnit.SECONDS))
                    }
                },
            )
            try {
                worker.start()
                assertTrue(entered.await(10, TimeUnit.SECONDS))
                val closeReturned = CountDownLatch(1)
                Thread({ s.close(); closeReturned.countDown() }, "p06-$op-closer").start()
                Thread.sleep(150)
                assertEquals("close 等写完成", 1L, closeReturned.count)
                release.countDown()
                worker.join(5_000)
                assertTrue(closeReturned.await(5, TimeUnit.SECONDS))
            } finally {
                P06PositiveHookRuntime.control = null
                release.countDown()
            }
            assertVmkZeroed(s)
            assertVaultIntactAndOpensWithOriginalPin(store)
            assertClosedOpsRejectWithoutWriting(store, s)
            val fresh = store.unlockWithPin(pin, deviceKey)
            try {
                if (op == "update") {
                    assertEquals("alpha-v2", fresh.reveal(idA))
                } else {
                    assertTrue(fresh.list().isEmpty())
                }
            } finally {
                fresh.close()
            }
        }
    }

    @Test
    fun `scrypt slot vault also survives close race with whole write and original pin`() {
        val store = newStore("scrypt")
        val scryptKdf = VaultKdf(alg = "scrypt", n = 1024, r = 8, p = 1, dkLen = 32)
        val s = store.createAndOpen(pin, deviceKey, scryptKdf).also { sessions += it }
        s.put(VaultPutInput(name = "before", secret = "b"), now = 1_700_000_001_000L)
        // 并发读写 + close：操作者线程循环 put 直到被 VaultClosedError 拒绝，文件始终可解且所有已完成条目可解。
        val stop = AtomicBoolean(false)
        val failure = java.util.concurrent.atomic.AtomicReference<Throwable?>(null)
        val writer = Thread({
            var i = 0
            try {
                while (!stop.get()) {
                    s.put(VaultPutInput(name = "w$i", secret = "v$i"), now = 1_700_000_002_000L + i)
                    i++
                }
            } catch (closed: VaultClosedError) {
                // 预期：close 之后下一次 put 在锁内被拒
            } catch (t: Throwable) {
                failure.set(t)
            }
        }, "scrypt-writer")
        writer.start()
        Thread.sleep(200)
        s.close()
        stop.set(true)
        writer.join(5_000)
        assertVmkZeroed(s)
        assertEquals(null, failure.get())
        assertVaultIntactAndOpensWithOriginalPin(store)
        assertClosedOpsRejectWithoutWriting(store, s)
    }
}
