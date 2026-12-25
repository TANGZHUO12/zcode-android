package com.tangzhuo.zcode.data

import com.tangzhuo.zcode.build.InstallFailure
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/**
 * P0-8 安装更新正向回归：后台 IO、installing 防重入、取消语义、权限 ON_RESUME 一次性重查、缺文件与存储满。
 */
class UpdateStoreInstallRegressionTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private class FakeUsageTransport : UsageTransport {
        val bodies = java.util.Collections.synchronizedList(mutableListOf<String>())
        override fun post(endpoint: String, jsonBody: String) {
            bodies += jsonBody
        }
    }

    private val stores = mutableListOf<UpdateStore>()
    private val transport = FakeUsageTransport()

    @After
    fun cleanUp() {
        stores.clear()
    }

    private fun info() = UpdateStore.Info(
        versionCode = 2026122408L,
        versionName = "1.7.8",
        apkUrl = "https://example.invalid/update.apk",
        sha256 = "unused",
        sizeBytes = 64L,
        changelog = "",
    )

    private fun manifest() = """
        {"channel":"tuya-zcode","versionCode":2026122408,"versionName":"1.7.8",
         "apkUrl":"https://example.invalid/update.apk","sha256":"x","sizeBytes":64}
    """.trimIndent()

    private fun newStore(
        apk: File?,
        canInstallPermission: (() -> Boolean)? = null,
        requestInstall: ((String, Boolean) -> Unit)? = null,
    ): UpdateStore {
        val usageReporter = UsageReporter(
            store = object : InstallationIdStore {
                override fun read(): String? = null
                override fun write(id: String): Boolean = true
            },
            transport = transport,
            endpoint = "https://usage.example.test/v1/usage/report",
            dispatcher = Dispatchers.Unconfined,
        )
        return UpdateStore(
            usageReporter = usageReporter,
            manifestLoader = { manifest() },
            promptStore = object : UpdatePromptStore {
                override fun read(): Pair<Long?, Long?> = null to null
                override fun write(installed: Long, target: Long) = Unit
            },
            versionCode = { 2026122400L },
            initialState = UpdateStore.State(
                phase = UpdateStore.Phase.Downloaded,
                info = info(),
                file = apk,
                progress = 1f,
            ),
            requestInstall = requestInstall,
            canInstallPermission = canInstallPermission,
        ).also { stores += it }
    }

    private fun newApk(name: String = "cache.apk"): File = File(temporary.root, name).apply { writeBytes(ByteArray(64) { 1 }) }

    private suspend fun awaitUntil(timeoutMs: Long = 3_000, predicate: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (predicate()) return
            delay(15)
        }
        assertTrue("condition not met within ${timeoutMs}ms", predicate())
    }

    @Test
    fun `10 concurrent installs only call installer once off caller thread and can install again after`() = runBlocking {
        val apk = newApk()
        val calls = AtomicInteger(0)
        val maxActive = AtomicInteger(0)
        val active = AtomicInteger(0)
        val callerThread = Thread.currentThread().name
        val fakeThreads = java.util.Collections.synchronizedList(mutableListOf<Thread>())
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)

        val store = newStore(apk) { _, launch ->
            assertTrue(launch)
            calls.incrementAndGet()
            fakeThreads += Thread.currentThread()
            val now = active.incrementAndGet()
            maxActive.accumulateAndGet(now) { a, b -> maxOf(a, b) }
            entered.countDown()
            try {
                release.await(5, TimeUnit.SECONDS)
            } finally {
                active.decrementAndGet()
            }
        }

        val jobs = coroutineScope {
            val deferreds = (1..10).map {
                async(Dispatchers.Default) { store.install() }
            }
            assertTrue(entered.await(3, TimeUnit.SECONDS))
            delay(200) // 给其余 9 个充分尝试重入的时间
            assertEquals(1, calls.get())
            assertEquals(1, maxActive.get())
            assertTrue(store.state.value.installing)
            release.countDown()
            deferreds.awaitAll()
        }

        assertEquals(1, calls.get())
        assertEquals(1, maxActive.get())
        assertFalse(store.state.value.installing)
        assertTrue(store.state.value.awaitingConfirmation)
        assertEquals(UpdateStore.Phase.Downloaded, store.state.value.phase)
        assertNotNull(store.state.value.file)
        assertTrue("installer must run on IO worker, not caller thread", fakeThreads.all { it.name != callerThread })
        assertTrue("install must not trigger usage reporting", transport.bodies.isEmpty())

        // 第一次结束后（系统取消或装完返回界面）可再次点击安装。
        store.install()
        assertEquals(2, calls.get())
        assertFalse(store.state.value.installing)
    }

    @Test
    fun `acceptPrompt preserves installing and does not lose finally reset`() = runBlocking {
        val apk = newApk()
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        val calls = AtomicInteger(0)
        val store = newStore(apk) { _, _ ->
            calls.incrementAndGet()
            entered.countDown()
            release.await(5, TimeUnit.SECONDS)
        }
        store.checkOnLaunch()
        assertNotNull(store.prompt.value)

        val job = launch(Dispatchers.Default) { store.install() }
        assertTrue(entered.await(3, TimeUnit.SECONDS))
        assertTrue(store.state.value.installing)

        store.acceptPrompt()
        assertTrue("acceptPrompt 整体构造 State 必须保留 installing", store.state.value.installing)

        release.countDown()
        job.join()
        assertFalse(store.state.value.installing)
        assertEquals(1, calls.get())
    }

    @Test
    fun `cancellation before entering IO calls installer zero times`() = runBlocking {
        val apk = newApk()
        val calls = AtomicInteger(0)
        val store = newStore(apk) { _, _ -> calls.incrementAndGet() }

        // 1) 未启动即取消的 lazy coroutine
        val lazyJob = async(start = CoroutineStart.LAZY) { store.install() }
        lazyJob.cancel()
        lazyJob.join()
        assertTrue(lazyJob.isCancelled)

        // 2) 协程体内先取消自己再调 install（withContext(Dispatchers.IO) 入口取消检查）
        val inner = launch {
            coroutineContext.cancel()
            store.install()
        }
        inner.join()
        assertTrue(inner.isCancelled)

        assertEquals(0, calls.get())
        assertFalse(store.state.value.installing)
        assertEquals(UpdateStore.Phase.Downloaded, store.state.value.phase)
        assertNotNull(store.state.value.file)
        assertFalse(store.state.value.awaitingConfirmation)
    }

    @Test
    fun `cancel during copy after commit keeps awaitingConfirmation and resets installing without resending`() = runBlocking {
        val apk = newApk()
        val calls = AtomicInteger(0)
        val copyStarted = CountDownLatch(1)
        val allowCommitFinish = CountDownLatch(1)
        val store = newStore(apk) { _, _ ->
            calls.incrementAndGet()
            copyStarted.countDown()
            // 模拟 ApkInstaller.request 的 copyTo + fsync + commit 不可被协程取消：等线程放行后完整提交
            allowCommitFinish.await(5, TimeUnit.SECONDS)
        }

        val job = launch(Dispatchers.Default) { store.install() }
        assertTrue(copyStarted.await(3, TimeUnit.SECONDS))
        assertTrue(store.state.value.installing)
        assertFalse(store.state.value.awaitingConfirmation)

        job.cancel() // 拷贝中外部取消
        allowCommitFinish.countDown()
        withTimeout(3_000) { job.join() }

        assertTrue(job.isCancelled)
        assertEquals("只调用安装器一次，绝不自动重发", 1, calls.get())
        assertFalse("finally 必须复位 installing，取消后按钮不能永久灰", store.state.value.installing)
        assertTrue("request 已提交系统：保留等待确认提示", store.state.value.awaitingConfirmation)
        assertEquals(UpdateStore.Phase.Downloaded, store.state.value.phase)
        assertNotNull(store.state.value.file)
        assertNull(store.state.value.error)
    }

    @Test
    fun `cancel during copy before commit rethrows CE without failure state and allows retry`() = runBlocking {
        val apk = newApk()
        val calls = AtomicInteger(0)
        val copyStarted = CountDownLatch(1)
        val allowAbort = CountDownLatch(1)
        val store = newStore(apk) { _, _ ->
            calls.incrementAndGet()
            if (calls.get() == 1) {
                copyStarted.countDown()
                allowAbort.await(5, TimeUnit.SECONDS)
                throw InstallFailure("session_failed", "session aborted before commit")
            }
        }

        val job = launch(Dispatchers.Default) { store.install() }
        assertTrue(copyStarted.await(3, TimeUnit.SECONDS))
        // 取消协程，同时底层会话在 commit 前失败
        job.cancel()
        allowAbort.countDown()
        job.join()

        assertTrue(job.isCancelled)
        assertFalse(store.state.value.installing)
        assertFalse(store.state.value.awaitingConfirmation)
        assertNotNull("未提交成功保留文件", store.state.value.file)

        // 取消后还能再点，下一次正常成功
        store.install()
        assertEquals(2, calls.get())
        assertTrue(store.state.value.awaitingConfirmation)
        assertFalse(store.state.value.installing)
    }

    @Test
    fun `permission failure maps state and ON_RESUME rechecks once without install or check report`() = runBlocking {
        val apk = newApk()
        val installCalls = AtomicInteger(0)
        val permissionChecks = AtomicInteger(0)
        val granted = AtomicBoolean(false)

        val store = newStore(
            apk,
            requestInstall = { _, _ ->
                installCalls.incrementAndGet()
                throw InstallFailure("permission_required", "permission required now")
            },
            canInstallPermission = {
                permissionChecks.incrementAndGet()
                granted.get()
            },
        )

        store.install()
        assertEquals(UpdateStore.Phase.Failed, store.state.value.phase)
        assertTrue(store.state.value.needsInstallPermission)
        assertEquals("permission required now", store.state.value.error)
        assertNotNull(store.state.value.file)
        assertFalse(store.state.value.installing)

        // 模拟用户点「去打开」进入权限页（按钮也会 markPermissionSettingsOpened），返回前权限已打开
        store.markPermissionSettingsOpened()
        granted.set(true)
        store.onResume()

        assertEquals(1, permissionChecks.get())
        assertFalse(store.state.value.needsInstallPermission)
        assertNull(store.state.value.error)
        assertEquals("ON_RESUME 绝不自动 install", 1, installCalls.get())
        assertTrue("ON_RESUME 绝不调 check() 上报", transport.bodies.isEmpty())
        assertNotNull(store.state.value.file)

        // 一次性消费：再来一次 ON_RESUME 不再查权限、不 install
        store.onResume()
        assertEquals(1, permissionChecks.get())
        assertEquals(1, installCalls.get())
        assertTrue(transport.bodies.isEmpty())

        // 已恢复权限后用户手动点安装可成功
        val okStore = newStore(
            apk,
            requestInstall = { _, _ -> },
            canInstallPermission = { true },
        )
        okStore.install()
        assertTrue(okStore.state.value.awaitingConfirmation)
    }

    @Test
    fun `ON_RESUME with permission still missing stays on permission prompt and consumes flag once`() = runBlocking {
        val apk = newApk()
        val checks = AtomicInteger(0)
        val store = newStore(
            apk,
            requestInstall = { _, _ -> throw InstallFailure("permission_required", "no perm") },
            canInstallPermission = { checks.incrementAndGet(); false },
        )
        store.install()
        assertTrue(store.state.value.needsInstallPermission)

        store.onResume()
        assertEquals(1, checks.get())
        assertTrue(store.state.value.needsInstallPermission)

        store.onResume()
        assertEquals(1, checks.get())
    }

    @Test
    fun `missing cached APK clears file prompts redownload and never calls installer`() = runBlocking {
        val missing = File(temporary.root, "gone.apk") // 不创建
        val calls = AtomicInteger(0)
        val store = newStore(missing) { _, _ -> calls.incrementAndGet() }

        store.install()
        assertEquals(0, calls.get())
        assertNull(store.state.value.file)
        assertEquals(UpdateStore.Phase.Failed, store.state.value.phase)
        assertEquals(StringsSettings.UPDATE_APK_MISSING_RETRY, store.state.value.error)
        assertFalse(store.state.value.needsInstallPermission)
        assertFalse(store.state.value.installing)

        // 占位后文件消失导致安装器报 not_found：同样清 file 提示重下
        val vanishing = newApk("vanish.apk")
        val store2 = newStore(vanishing) { _, _ ->
            vanishing.delete()
            throw InstallFailure("not_found", "not found")
        }
        store2.install()
        assertNull(store2.state.value.file)
        assertEquals(UpdateStore.Phase.Failed, store2.state.value.phase)
        assertEquals(StringsSettings.UPDATE_APK_MISSING_RETRY, store2.state.value.error)
        assertNotNull("info 保留，界面给重新下载入口", store2.state.value.info)
    }

    @Test
    fun `storage full InstallFailure and generic IO failure keep file and allow retry`() = runBlocking {
        val apk = newApk()
        val behavior = AtomicReference<(String, Boolean) -> Unit>({ _, _ ->
            throw InstallFailure("session_failed", "ENOSPC: No space left on device")
        })
        val store = newStore(apk) { path, launch -> behavior.get().invoke(path, launch) }

        store.install()
        assertEquals(UpdateStore.Phase.Failed, store.state.value.phase)
        assertEquals(apk, store.state.value.file)
        assertFalse(store.state.value.needsInstallPermission)
        assertFalse(store.state.value.installing)
        assertTrue(store.state.value.error.orEmpty().contains("ENOSPC"))

        // 普通 IOException（非 InstallFailure）也保留文件
        behavior.set { _, _ -> throw IOException("write failed: ENOSPC") }
        store.install()
        assertEquals(UpdateStore.Phase.Failed, store.state.value.phase)
        assertEquals(apk, store.state.value.file)
        assertFalse(store.state.value.installing)

        // 恢复正常后重试成功
        behavior.set { _, _ -> }
        store.install()
        assertTrue(store.state.value.awaitingConfirmation)
        assertEquals(UpdateStore.Phase.Downloaded, store.state.value.phase)
        assertFalse(store.state.value.installing)
        assertEquals(apk, store.state.value.file)
    }

    @Test
    fun `installLock is non-suspending monitor and no Mutex queue`() {
        // 结构钉住：不引入 kotlinx.coroutines.sync.Mutex 做安装排队
        val source = File(System.getProperty("user.dir"), "src/main/java/com/tangzhuo/zcode/data/UpdateStore.kt")
        if (source.isFile) {
            val text = source.readText()
            assertFalse(text.contains("kotlinx.coroutines.sync"))
            assertFalse(text.contains("Mutex("))
            assertTrue(text.contains("installLock"))
        }
    }
}
