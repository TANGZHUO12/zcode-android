package com.tangzhuo.zcode.ui.theme

import androidx.compose.ui.unit.IntRect
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * 贴图加载状态机与像素内开窗测量的真实行为测试：用真实后台线程与多线程并发验证，
 * 证明主线程（调用线程）从不执行解码、加载中去重、失败不抛异常也不无限重试。
 */
class ArtTextureCacheBehaviorTest {

    private fun awaitUntil(timeoutMs: Long = 3000, cond: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (cond()) return
            Thread.sleep(10)
        }
        assertTrue("条件未在 ${timeoutMs}ms 内满足", cond())
    }

    @Test
    fun `caller thread never runs loader and non-blocking peek returns immediately while decode is pending`() {
        val caller = Thread.currentThread()
        val loadStarted = CountDownLatch(1)
        val releaseLoad = CountDownLatch(1)
        val loadCount = AtomicInteger(0)
        val loadThreads = java.util.Collections.synchronizedList(mutableListOf<Thread>())
        val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "test-decode-worker") }
        try {
            val cache = AsyncTextureCache<String>(executor) { id ->
                loadCount.incrementAndGet()
                loadThreads.add(Thread.currentThread())
                loadStarted.countDown()
                releaseLoad.await(3, TimeUnit.SECONDS)
                "tex-$id"
            }
            val changes = AtomicInteger(0)
            cache.setOnChanged { changes.incrementAndGet() }

            val t0 = System.nanoTime()
            assertNull(cache.peek(7))
            val scheduled = cache.request(7)
            assertTrue(scheduled)
            assertFalse("已排队再 request 不应重复投递", cache.request(7))
            assertTrue("request 应立即返回", (System.nanoTime() - t0) / 1_000_000 < 300)

            assertTrue(loadStarted.await(2, TimeUnit.SECONDS))
            // 解码线程还卡在 latch 上：调用线程 peek 必须立即返回 null，绝不阻塞等解码！
            val peekStart = System.nanoTime()
            val pending = cache.peek(7)
            val peekMs = (System.nanoTime() - peekStart) / 1_000_000
            assertNull(pending)
            assertTrue("peek 在解码未完成时不能阻塞（耗时 ${peekMs}ms）", peekMs < 100)

            releaseLoad.countDown()
            awaitUntil { cache.peek(7) != null }
            assertEquals("tex-7", cache.peek(7))
            assertEquals(1, loadCount.get())
            assertEquals(1, changes.get())
            assertTrue("loader 必须跑在非调用线程", loadThreads.none { it === caller })
            assertTrue("loader 必须在指定 worker 线程", loadThreads.all { it.name == "test-decode-worker" })
            // 已缓存再 request 不重复加载
            assertFalse(cache.request(7))
            assertEquals(1, loadCount.get())
        } finally {
            releaseLoad.countDown()
            executor.shutdownNow()
        }
    }

    @Test
    fun `concurrent requests for the same id from many threads load exactly once`() {
        val pool = Executors.newFixedThreadPool(12)
        val loaderCalls = AtomicInteger(0)
        val startLatch = CountDownLatch(1)
        val releaseSlowLoad = CountDownLatch(1)
        val loaderStarted = CountDownLatch(1)
        val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "dedup-worker") }
        try {
            val cache = AsyncTextureCache<Int>(executor) { id ->
                loaderCalls.incrementAndGet()
                loaderStarted.countDown()
                releaseSlowLoad.await(3, TimeUnit.SECONDS)
                id * 100
            }
            val threads = (1..20).map {
                Thread {
                    startLatch.await()
                    cache.request(3)
                    cache.peek(3) // 同时 peek，不触发加载
                }
            }
            threads.forEach { it.start() }
            startLatch.countDown()
            threads.forEach { it.join(3000) }
            assertTrue(loaderStarted.await(2, TimeUnit.SECONDS))
            assertEquals(1, loaderCalls.get())
            assertTrue("加载中 peek 仍是 null 且立刻返回", cache.peek(3) == null)

            releaseSlowLoad.countDown()
            awaitUntil { cache.peek(3) != null }
            assertEquals(300, cache.peek(3))
            assertEquals("并发请求必须去重为一次 loader 调用", 1, loaderCalls.get())
        } finally {
            releaseSlowLoad.countDown()
            executor.shutdownNow()
            pool.shutdownNow()
        }
    }

    @Test
    fun `failed loads are cached as failures without throwing and do not poison other ids`() {
        val calls = AtomicInteger(0)
        val cache = AsyncTextureCache<String>(Executor { it.run() }) { id -> // 测试用手动同步 Executor，此处直接验证状态转换逻辑
            calls.incrementAndGet()
            when (id) {
                1 -> null // 返回 null 的失败
                2 -> throw IllegalStateException("decode boom") // 抛异常也按失败兜底
                else -> "ok-$id"
            }
        }
        assertTrue(cache.request(1))
        assertNull(cache.peek(1))
        assertTrue(cache.isFailed(1))
        assertFalse("失败项不无限重试", cache.request(1))

        assertTrue(cache.request(2))
        assertNull(cache.peek(2))
        assertTrue(cache.isFailed(2))
        assertFalse(cache.request(2))

        assertTrue(cache.request(3))
        assertEquals("ok-3", cache.peek(3))
        assertFalse(cache.isFailed(3))
        assertEquals(3, calls.get())
    }

    @Test
    fun `ArtTextureStore returns null without throwing or decoding when resources not installed`() {
        // 不调用 install(resources)：ArtTextureStore.get 只做非阻塞查表并触发后台任务，后台任务因无 resources 直接返回 null。
        val t0 = System.nanoTime()
        val first = ArtTextureStore[987654321]
        val dtMs = (System.nanoTime() - t0) / 1_000_000
        assertNull(first)
        assertTrue(dtMs < 500)
    }

    @Test
    fun `measureInnerInset finds inside of ink border on filled panel and transparent opening on clear frame`() {
        // 60×40 内容区，外圈 5px 实底边框 + 内部实底纸面：filled=true 时 innerInset 约等于边框厚 5。
        val w = 60
        val h = 40
        val cream = 0xFFFAFAFA.toInt()
        val ink = 0xFF202020.toInt()
        val filled = IntArray(w * h) { i ->
            val x = i % w
            val y = i / w
            if (x < 5 || x >= w - 5 || y < 5 || y >= h - 5) ink else cream
        }
        val content = IntRect(0, 0, w, h)
        val insetFilled = measureInnerInset(w, h, filled, content, measureFill(w, filled, content))
        assertEquals(4, insetFilled.size)
        assertEquals(5, insetFilled[0])
        assertEquals(5, insetFilled[1])
        assertEquals(5, insetFilled[2])
        assertEquals(5, insetFilled[3])

        // 中央透明外框：内部是 alpha=0，filled=false 时 innerInset 找到透明内区起点（同样约 5px）。
        val clear = IntArray(w * h) { i ->
            val x = i % w
            val y = i / w
            if (x < 5 || x >= w - 5 || y < 5 || y >= h - 5) ink else 0
        }
        val insetClear = measureInnerInset(w, h, clear, content, measureFill(w, clear, content))
        assertEquals(5, insetClear[0])
        assertEquals(5, insetClear[1])
        assertEquals(5, insetClear[2])
        assertEquals(5, insetClear[3])
    }

    private fun fakeTexture(id: Int): ArtTexture {
        val bitmap = java.lang.reflect.Proxy.newProxyInstance(
            androidx.compose.ui.graphics.ImageBitmap::class.java.classLoader,
            arrayOf(androidx.compose.ui.graphics.ImageBitmap::class.java),
        ) { _, method, _ ->
            when (method.name) {
                "getWidth", "getHeight" -> 4
                "toString" -> "fake-image-$id"
                "hashCode" -> id
                "equals" -> false
                else -> throw UnsupportedOperationException("test proxy should not call ${method.name}")
            }
        } as androidx.compose.ui.graphics.ImageBitmap
        return ArtTexture(id, bitmap, ArtTextureMetrics(IntRect(0, 0, 4, 4), filled = false, titleLine = null, innerInset = intArrayOf(1, 1, 1, 1)))
    }

    @Test
    fun `AsyncTextureCache clearFailed allows retry after failure`() {
        val attempts = AtomicInteger(0)
        val cache = AsyncTextureCache<String>(Executor { it.run() }) { _ -> if (attempts.incrementAndGet() == 1) null else "recovered" }
        assertTrue(cache.request(5))
        assertTrue(cache.isFailed(5))
        assertFalse(cache.request(5))
        cache.clearFailed()
        assertFalse(cache.isFailed(5))
        assertTrue(cache.request(5))
        assertEquals("recovered", cache.peek(5))
    }

    @Test
    fun `ArtTextureStore get and preload before install are not poisoned into failed and recover after install`() {
        val store = ArtTextureStore
        store.resetForTest()
        val texA = fakeTexture(8801)
        val texB = fakeTexture(8802)
        val calls = java.util.concurrent.ConcurrentHashMap.newKeySet<Int>()
        try {
            // install 之前反复 get 和 preload：不应投递后台解码，也不应把 id 放进 failed。
            assertNull(store[8801])
            assertNull(store[8801])
            store.preload(listOf(8802))
            Thread.sleep(60)
            assertEquals(0, store.inFlightCountForTest())
            assertFalse("install 前 get 绝不能记为永久失败", store.isFailedForTest(8801))
            assertFalse("install 前 preload 绝不能记为永久失败", store.isFailedForTest(8802))

            // install 后：此前感兴趣的 8801 / 8802 自动补投后台完成（不需要外部再 get 触发一次也能入缓存）。
            store.installLoader { id ->
                calls.add(id)
                when (id) {
                    8801 -> texA
                    8802 -> texB
                    else -> null
                }
            }
            awaitUntil { store.peekForTest(8801) !== null && store.peekForTest(8802) !== null }
            assertEquals(texA, store[8801])
            assertEquals(texB, store[8802])
            assertFalse(store.isFailedForTest(8801))
            assertFalse(store.isFailedForTest(8802))
            assertEquals(setOf(8801, 8802), calls.toSet())
        } finally {
            store.resetForTest()
        }
    }

    @Test
    fun `ArtTextureStore failed loads clear and automatically reload when installLoader runs again`() {
        val store = ArtTextureStore
        store.resetForTest()
        val tex = fakeTexture(9901)
        val secondCalls = AtomicInteger(0)
        try {
            // 解码器已装但资源损坏返回 null：会记录失败。
            store.installLoader { _ -> null }
            assertNull(store[9901])
            awaitUntil { store.isFailedForTest(9901) }
            assertNull(store[9901])
            assertFalse("失败期无变化时普通 get 返回 null", store.peekForTest(9901) != null)

            // 重新 install（例如晚到的正式解码器装好）：clearFailed 且自动重投 interestedIds，无需先手动 get。
            store.installLoader {
                secondCalls.incrementAndGet()
                tex
            }
            awaitUntil { store.peekForTest(9901) != null }
            assertEquals(tex, store.peekForTest(9901))
            assertEquals(1, secondCalls.get())
            assertFalse(store.isFailedForTest(9901))
        } finally {
            store.resetForTest()
        }
    }

}
