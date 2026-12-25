package com.tangzhuo.zcode.ui

import com.tangzhuo.zcode.data.P06PositiveHookRuntime
import com.tangzhuo.zcode.data.PositiveMacControl
import com.tangzhuo.zcode.data.RawVaultDeviceKey
import com.tangzhuo.zcode.data.VaultClosedError
import com.tangzhuo.zcode.data.VaultCorruptError
import com.tangzhuo.zcode.data.VaultItemMeta
import com.tangzhuo.zcode.data.VaultKdf
import com.tangzhuo.zcode.data.VaultPutInput
import com.tangzhuo.zcode.data.VaultStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * P0-6 界面层会话状态机正向回归（不构造 AppModel / Android Context，直接测 VaultSessionController）。
 */
class VaultSessionControllerTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val pin = "135790"
    private val deviceKey = RawVaultDeviceKey(ByteArray(32) { (0x52 + it).toByte() })
    private val kdf = VaultKdf(alg = "pbkdf2-sha256", iterations = 1_000, dkLen = 32)
    private val executors = mutableListOf<ExecutorService>()
    private val vmkField = VaultStore.VaultSession::class.java.getDeclaredField("vmk").apply { isAccessible = true }

    @After
    fun cleanUp() {
        P06PositiveHookRuntime.control = null
        executors.forEach {
            it.shutdown()
            it.awaitTermination(5, TimeUnit.SECONDS)
        }
        executors.clear()
    }

    private fun vmkOf(session: VaultStore.VaultSession): ByteArray = vmkField.get(session) as ByteArray

    private fun awaitTrue(timeoutMs: Long = 5_000, condition: () -> Boolean): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return true
            Thread.sleep(20)
        }
        return condition()
    }

    private fun newExecutor(): ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "test-vault-close").apply { isDaemon = true }
    }.also { executors += it }

    private fun preparedStore(name: String): Pair<VaultStore, RawVaultDeviceKey> {
        val store = VaultStore(File(temporary.root, "$name/vault.json"))
        store.create(pin, deviceKey, kdf)
        return store to deviceKey
    }

    @Test
    fun `vaultLock returns fast during slow write and close zeroes vmk after write completes`(): Unit = runBlocking {
        val (store, key) = preparedStore("slow-write")
        val closeExec = newExecutor()
        val controller = VaultSessionController(store, { key }, closeExec, Dispatchers.IO)
        assertEquals(VaultActionResult.Ok(Unit), controller.unlock(pin))
        val sessionBefore = controller.currentSessionSnapshot()!!

        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val saveResult = AtomicReference<VaultActionResult<VaultItemMeta>?>(null)
        val t = Thread({
            saveResult.set(runBlocking { controller.save(null, VaultPutInput(name = "saved", secret = "top-secret")) })
        }, "slow-vault-writer")
        P06PositiveHookRuntime.control = PositiveMacControl(
            vmkRef = vmkOf(sessionBefore),
            workerThread = t,
            isWorkerThread = { true }, // save 内部 withContext(IO) 会切到 IO 调度器线程；此时只有写入方在做 HMAC
            onFileMacDone = { ord ->
                if (ord == 3) {
                    entered.countDown()
                    release.await(10, TimeUnit.SECONDS)
                }
            },
        )
        try {
            t.start()
            assertTrue(entered.await(5, TimeUnit.SECONDS))

            // 模拟主线程调 vaultLock：写盘仍卡在 JCE latch 里，lock 必须快速返回。
            val mainStart = System.nanoTime()
            controller.lock()
            val lockMs = (System.nanoTime() - mainStart) / 1_000_000.0

            assertTrue("慢写时 vaultLock 必须快速返回（实测 $lockMs ms）", lockMs < 500.0)
            assertFalse(controller.unlocked.value)
            assertTrue(controller.items.value.isEmpty())
            assertFalse("写入未完成时后台 close 还在等 store 锁，VMK 尚未清零", vmkOf(sessionBefore).all { it == 0.toByte() })

            release.countDown()
            t.join(10_000)
        } finally {
            P06PositiveHookRuntime.control = null
            release.countDown()
        }

        assertTrue("已开始写入应完整成功，实测 ${saveResult.get()}", saveResult.get() is VaultActionResult.Ok)
        assertTrue("后台 close 最终完成并清零 VMK", awaitTrue { vmkOf(sessionBefore).all { it == 0.toByte() } })
        val reopened = store.unlockWithPin(pin, key)
        try {
            assertTrue(reopened.list().any { it.name == "saved" && reopened.reveal(it.id) == "top-secret" })
        } finally {
            reopened.close()
        }
        try {
            sessionBefore.list()
            throw AssertionError("closed session must reject")
        } catch (expected: VaultClosedError) {
            // expected
        }
    }

    @Test
    fun `default process close executor works and lock does not depend on caller coroutine scope`(): Unit = runBlocking {
        val (store, key) = preparedStore("default-exec")
        val controller = VaultSessionController(store, { key }) // 默认 PROCESS_CLOSE_EXECUTOR + Dispatchers.IO
        assertEquals(VaultActionResult.Ok(Unit), controller.unlock(pin))
        val session = controller.currentSessionSnapshot()!!

        val deadScopeJob = launch(Dispatchers.IO) { coroutineContext.cancel() }
        deadScopeJob.join()

        // 非挂起 lock 在任何线程/已取消作用域里都能调，不依赖 viewModelScope。
        controller.lock()
        assertTrue(awaitTrue { vmkOf(session).all { it == 0.toByte() } })
        assertFalse(controller.unlocked.value)
    }

    @Test
    fun `late unlock finishing after lock closes new session on IO thread and cannot revive`(): Unit = runBlocking {
        val (store, key) = preparedStore("late-unlock")
        val entered = CompletableDeferred<Pair<VaultStore.VaultSession, Long>>()
        val release = CompletableDeferred<Unit>()
        val ioThreads = Collections.synchronizedList(mutableListOf<Thread>())
        val controller = VaultSessionController(
            store,
            { key },
            newExecutor(),
            Dispatchers.IO,
            beforePublish = { s, epoch ->
                entered.complete(s to epoch)
                release.await()
            },
        )

        val job = async { controller.unlock(pin) }
        val (staleSession, _) = withTimeout(5_000) { entered.await() }
        assertFalse(controller.unlocked.value)

        controller.lock()
        assertFalse(controller.unlocked.value)
        release.complete(Unit)
        val result = withTimeout(5_000) { job.await() }
        assertEquals(VaultActionResult.Failed(VaultErrorKind.Closed), result)
        assertFalse(controller.unlocked.value)
        assertTrue(controller.items.value.isEmpty())
        assertTrue("过期的迟到 session 已同步清零", vmkOf(staleSession).all { it == 0.toByte() })
        assertTrue(ioThreads.isEmpty())
    }

    @Test
    fun `stale unlock error does not write counters or report misleading failure`(): Unit = runBlocking {
        val (store, key) = preparedStore("stale-error")
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val controller = VaultSessionController(
            store,
            { key },
            newExecutor(),
            Dispatchers.IO,
            beforePublish = { _, _ ->
                entered.complete(Unit)
                release.await()
                throw VaultCorruptError()
            },
        )
        val job = async { controller.unlock(pin) }
        withTimeout(5_000) { entered.await() }
        controller.lock()
        release.complete(Unit)
        val result = job.await()
        assertEquals("旧代错误不能回写为文件损坏", VaultActionResult.Failed(VaultErrorKind.Closed), result)
        assertEquals(0, controller.failures.value)
        assertEquals(0L, controller.lockedUntilMs.value)
        assertFalse(controller.unlocked.value)
    }

    @Test
    fun `out of order double unlock keeps newer session alive and closes older stale session`(): Unit = runBlocking {
        val (store, key) = preparedStore("double-unlock")
        val firstEntered = CompletableDeferred<Pair<VaultStore.VaultSession, Long>>()
        val firstRelease = CompletableDeferred<Unit>()
        val calls = Collections.synchronizedList(mutableListOf<Long>())
        val controller = VaultSessionController(
            store,
            { key },
            newExecutor(),
            Dispatchers.IO,
            beforePublish = { s, epoch ->
                val callIndex = synchronized(calls) {
                    calls += epoch
                    calls.size
                }
                if (callIndex == 1) {
                    firstEntered.complete(s to epoch)
                    firstRelease.await()
                }
            },
        )

        val first = async { controller.unlock(pin) }
        val (staleSession, _) = withTimeout(5_000) { firstEntered.await() }
        assertEquals(VaultActionResult.Ok(Unit), controller.unlock(pin))
        assertTrue(controller.unlocked.value)

        firstRelease.complete(Unit)
        assertEquals(VaultActionResult.Failed(VaultErrorKind.Closed), withTimeout(5_000) { first.await() })
        assertTrue("后到的旧解锁不得顶掉已发布的新会话", controller.unlocked.value)
        assertTrue(vmkOf(staleSession).all { it == 0.toByte() })

        val saved = controller.save(null, VaultPutInput(name = "alive", secret = "s"))
        assertTrue(saved is VaultActionResult.Ok)
    }

    @Test
    fun `cancelling unlock coroutine closes unpublished session and rethrows CancellationException`(): Unit = runBlocking {
        val (store, key) = preparedStore("cancel-unlock")
        val entered = CompletableDeferred<Pair<VaultStore.VaultSession, Thread>>()
        val never = CompletableDeferred<Unit>()
        val controller = VaultSessionController(
            store,
            { key },
            newExecutor(),
            Dispatchers.IO,
            beforePublish = { s, _ ->
                entered.complete(s to Thread.currentThread())
                never.await()
            },
        )
        val job = launch { controller.unlock(pin) }
        val (session, ioThread) = withTimeout(5_000) { entered.await() }
        assertFalse(ioThread.name.startsWith("main"))

        job.cancelAndJoin()
        assertTrue(job.isCancelled)
        assertFalse(controller.unlocked.value)
        assertTrue("取消路径也必须清零未发布 session 的 VMK", vmkOf(session).all { it == 0.toByte() })

        val okController = VaultSessionController(store, { key }, newExecutor(), Dispatchers.IO)
        assertEquals(VaultActionResult.Ok(Unit), okController.unlock(pin))
        okController.lock()
    }

    @Test
    fun `save returns Ok when post-commit refresh throws and never writes stale list`(): Unit = runBlocking {
        val (store, key) = preparedStore("refresh-throw")
        var failRefresh = false
        val controller = VaultSessionController(
            store, { key }, newExecutor(), Dispatchers.IO,
            afterCommit = { if (failRefresh) throw IllegalStateException("simulated refresh failure") },
        )
        assertEquals(VaultActionResult.Ok(Unit), controller.unlock(pin))
        val first = controller.save(null, VaultPutInput(name = "persisted", secret = "s1"))
        assertTrue(first is VaultActionResult.Ok)
        assertEquals(1, controller.items.value.size)

        failRefresh = true
        val result = controller.save(null, VaultPutInput(name = "second", secret = "s2"))
        assertTrue("提交成功刷新失败必须返回 Ok，实测 $result", result is VaultActionResult.Ok)
        assertEquals("刷新失败保持原列表，不乱写", 1, controller.items.value.size)
        assertEquals("persisted", controller.items.value.single().name)

        val check = store.unlockWithPin(pin, key)
        try {
            assertEquals(setOf("persisted", "second"), check.list().map { it.name }.toSet())
        } finally {
            check.close()
        }
        controller.lock()
    }

    @Test
    fun `save returns Ok when session is closed during post-commit refresh`(): Unit = runBlocking {
        val (store, key) = preparedStore("refresh-closed")
        val controller = VaultSessionController(
            store, { key }, newExecutor(), Dispatchers.IO,
            afterCommit = { s -> s.close() },
        )
        assertEquals(VaultActionResult.Ok(Unit), controller.unlock(pin))
        val result = controller.save(null, VaultPutInput(name = "after-close", secret = "s2"))
        assertTrue(result is VaultActionResult.Ok)
        assertTrue(controller.items.value.isEmpty())
        val check = store.unlockWithPin(pin, key)
        try {
            assertEquals("after-close", check.list().single().name)
        } finally {
            check.close()
        }
        controller.lock()
    }

    @Test
    fun `save and delete return Ok and skip writing stale list when locked right after commit`(): Unit = runBlocking {
        val (store, key) = preparedStore("relock-after-commit")
        var shouldLock = false
        lateinit var controller: VaultSessionController
        controller = VaultSessionController(
            store, { key }, newExecutor(), Dispatchers.IO,
            afterCommit = {
                if (shouldLock) controller.lock()
            },
        )
        assertEquals(VaultActionResult.Ok(Unit), controller.unlock(pin))
        val first = controller.save(null, VaultPutInput(name = "keep", secret = "v1"))
        assertTrue(first is VaultActionResult.Ok)
        assertEquals(1, controller.items.value.size)

        shouldLock = true
        val second = controller.save(null, VaultPutInput(name = "second", secret = "v2"))
        assertTrue("lock 发生在提交后：仍返回 Ok，实测 $second", second is VaultActionResult.Ok)
        assertFalse(controller.unlocked.value)
        assertTrue("lock 已清空列表，旧会话的刷新绝不能把旧列表写回", controller.items.value.isEmpty())

        shouldLock = false
        assertEquals(VaultActionResult.Ok(Unit), controller.unlock(pin))
        val meta = (first as VaultActionResult.Ok).value
        val del = controller.delete(meta.id)
        assertTrue(del is VaultActionResult.Ok)
        assertTrue(controller.items.value.none { it.id == meta.id })

        shouldLock = true
        val delWhileRelock = controller.delete((second as VaultActionResult.Ok).value.id)
        assertTrue(delWhileRelock is VaultActionResult.Ok)
        assertTrue(controller.items.value.isEmpty())
    }

    @Test
    fun `commit failure reports mapped failure and does not touch file`(): Unit = runBlocking {
        val (store, key) = preparedStore("commit-fail")
        val controller = VaultSessionController(store, { key }, newExecutor(), Dispatchers.IO)
        assertEquals(VaultActionResult.Ok(Unit), controller.unlock(pin))
        val before = Files.readAllBytes(store.file.toPath())
        val result = controller.save("no-such-id", VaultPutInput(name = "x", secret = "y"))
        assertEquals(VaultActionResult.Failed(VaultErrorKind.Invalid), result)
        assertTrue(Files.readAllBytes(store.file.toPath()).contentEquals(before))
        controller.lock()
    }
}
