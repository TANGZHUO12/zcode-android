package com.tangzhuo.zcode.ui.settings

import com.tangzhuo.zcode.data.jsonObj
import com.tangzhuo.zcode.ui.StringsSettings
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import kotlinx.serialization.json.JsonObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.atomic.AtomicInteger

class NasOperationDispatcherTest {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    @After
    fun tearDown() {
        scope.cancel()
    }

    private suspend fun await(what: String, condition: () -> Boolean) {
        withTimeout(10_000) {
            while (!condition()) yield()
        }
    }

    @Test
    fun `queue wait is not part of an action timeout`() = runBlocking {
        val dispatcher = NasOperationDispatcher(scope, timeoutMs = 500)
        val started = CompletableDeferred<Unit>()
        val first = async { dispatcher.submit { started.complete(Unit); delay(300); "first" } }
        started.await()
        val second = async { dispatcher.submit { delay(300); "second" } }
        val third = async { dispatcher.submit { delay(10); "third" } }
        // 总排队明显超过 500ms，但每个真实动作都在自己的预算内。
        assertEquals("first", first.await())
        assertEquals("second", second.await())
        assertEquals("third", third.await())
        await("busy 归零") { dispatcher.busy.value == 0 }
    }

    @Test
    fun `cancelling the caller drops only the callback not the running transaction`() = runBlocking {
        val dispatcher = NasOperationDispatcher(scope)
        val started = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val finished = CompletableDeferred<Unit>()
        var committed = false
        val caller = async {
            dispatcher.submit {
                started.complete(Unit)
                release.await()
                committed = true
                finished.complete(Unit)
            }
        }
        started.await()
        caller.cancel()
        assertFalse(caller.isActive)
        assertFalse(finished.isCompleted)
        release.complete(Unit)
        finished.await()
        assertTrue(committed)
        await("取消回调后 busy 归零") { dispatcher.busy.value == 0 }
    }

    @Test
    fun `concurrent submissions keep an atomic busy count`() = runBlocking {
        val dispatcher = NasOperationDispatcher(scope)
        val jobs = (1..80).map { async { dispatcher.submit { yield(); it } } }
        assertEquals((1..80).toList(), jobs.map { it.await() })
        await("全部完成") { dispatcher.busy.value == 0 }
    }

    @Test
    fun `a failed transaction repairs once and a failed repair is reported without deadlock`() = runBlocking {
        var repairs = 0
        val dispatcher = NasOperationDispatcher(scope, repair = { repairs++ })
        val failed = runCatching { dispatcher.submit { error("write failed") } }
        assertTrue(failed.isFailure)
        await("修复一次") { repairs == 1 }
        await("修复后 busy 归零") { dispatcher.busy.value == 0 }

        var reported = 0
        val failingRepair = NasOperationDispatcher(
            scope,
            repair = { error("repair failed") },
            onRepairFailure = { reported++ },
        )
        val second = runCatching { failingRepair.submit { error("another write failure") } }
        assertTrue(second.isFailure)
        await("修复失败有提示") { reported == 1 }
        await("修复失败后 busy 仍归零") { failingRepair.busy.value == 0 }
    }

    @Test
    fun `a cancelled scope fails without leaking busy`() = runBlocking {
        val cancelled = CoroutineScope(SupervisorJob() + Dispatchers.Default).also { it.cancel() }
        val dispatcher = NasOperationDispatcher(cancelled)
        val result = runCatching { dispatcher.submit { "must not run" } }
        assertTrue(result.exceptionOrNull() is kotlinx.coroutines.CancellationException)
        assertEquals(0, dispatcher.busy.value)
    }

    @Test
    fun `a cancellation inside the transaction is rethrown and busy still resets`() = runBlocking {
        val dispatcher = NasOperationDispatcher(scope)
        val result = runCatching { dispatcher.submit { throw kotlinx.coroutines.CancellationException("stop") } }
        assertTrue(result.exceptionOrNull() is kotlinx.coroutines.CancellationException)
        await("取消后 busy 归零") { dispatcher.busy.value == 0 }
    }

    @Test
    fun `a timeout is an ordinary failure and still enters the repair path`() = runBlocking {
        var repairs = 0
        val dispatcher = NasOperationDispatcher(scope, timeoutMs = 20, repair = { repairs++ })
        val result = runCatching { dispatcher.submit { delay(200); "too late" } }
        assertTrue(result.exceptionOrNull() is kotlinx.coroutines.TimeoutCancellationException)
        await("超时按失败进入 repair") { repairs == 1 }
        await("超时后 busy 归零") { dispatcher.busy.value == 0 }
    }

    @Test
    fun `forget failure never schedules a repair that could reopen NAS`() = runBlocking {
        var repairs = 0
        val dispatcher = NasOperationDispatcher(scope, repair = { repairs++ })
        val result = runCatching { dispatcher.submit(repairOnFailure = false) { error("mcp kept manual") } }
        assertTrue(result.isFailure)
        yield()
        assertEquals(0, repairs)
        await("忘记失败后 busy 归零") { dispatcher.busy.value == 0 }
    }

    private class MemoryPrefs(
        override var base: String = "http://192.168.1.5:8787",
        override var token: String = "nas-token",
        override var name: String = "nas-host",
        override var mode: String = "necessary",
        override var enabled: Boolean = true,
    ) : NasActionPrefs {
        override val paired: Boolean get() = base.isNotEmpty() && token.isNotEmpty()

        override fun forget() {
            base = ""
            token = ""
            name = ""
            enabled = false
        }
    }

    private class FakeBackend(
        override val scope: CoroutineScope,
        private val onSync: (active: Boolean, expected: JsonObject?, next: JsonObject?) -> JsonObject,
    ) : NasActionBackend {
        val refreshCalls = AtomicInteger(0)
        val repairNotices = AtomicInteger(0)
        val syncCalls = Collections.synchronizedList(mutableListOf<Boolean>())

        override suspend fun syncNas(active: Boolean, expected: JsonObject?, next: JsonObject?): JsonObject {
            syncCalls += active
            return onSync(active, expected, next)
        }

        override fun refreshStores() {
            refreshCalls.incrementAndGet()
        }

        override fun notifyRepairFailure() {
            repairNotices.incrementAndGet()
        }

        override suspend fun loadUserNasMcp(): JsonObject? = null

        override suspend fun upsertMcp(name: String, config: JsonObject, projectPath: String?, enabled: Boolean) = Unit
    }

    @Test
    fun `setEnabled(false) with keptManual conflict keeps switch on and does not refresh`() = runBlocking {
        val prefs = MemoryPrefs(enabled = true)
        val backend = FakeBackend(scope) { _, _, _ ->
            jsonObj("ok" to true, "mcp" to jsonObj("changed" to false, "keptManual" to true))
        }
        val actions = NasActions(backend, prefs)

        val result = runCatching { actions.setEnabled(false) }
        assertTrue("keptManual 时 setEnabled(false) 必须失败", result.isFailure)
        assertTrue(result.exceptionOrNull() is IllegalStateException)
        assertEquals(StringsSettings.NAS_MCP_CONFLICT, result.exceptionOrNull()?.message)
        assertTrue("服务端没删 MCP 时本地总开关不得变成 false", prefs.enabled)
        assertTrue(prefs.paired)
        assertEquals("nas-token", prefs.token)
        assertEquals(0, backend.refreshCalls.get())

        // 既有 repairOnFailure=true 的后置 reconcile 也不得越权改本地开关或触发列表刷新。
        delay(150)
        await("setEnabled 冲突后 busy 归零") { actions.busy.value == 0 }
        assertTrue(prefs.enabled)
        assertEquals(0, backend.refreshCalls.get())
    }

    @Test
    fun `setEnabled(false) and forget rejected by engine for a manual nas entry keep switch and pairing`() = runBlocking {
        // 真实引擎在手动冲突时走严格路径直接回错误（/nas/state 回 ok:false，CliStore 把它抛成异常），不是回 keptManual:true。
        // 2026-12-25 复核前旧引擎在关闭方向回 keptManual:false，界面把开关写成关、钥匙清掉，而手动 nas 的工具还在。
        val prefs = MemoryPrefs(enabled = true)
        val backend = FakeBackend(scope) { active, _, _ ->
            throw IllegalStateException("已有不同的手动 nas MCP 配置，${if (active) "未覆盖" else "未删除"}")
        }
        val actions = NasActions(backend, prefs)

        val off = runCatching { actions.setEnabled(false) }
        assertTrue(off.isFailure)
        assertEquals("已有不同的手动 nas MCP 配置，未删除", off.exceptionOrNull()?.message)
        assertTrue("引擎没确认删除时开关不得变成 false", prefs.enabled)
        assertTrue(prefs.paired)
        assertEquals("nas-token", prefs.token)
        await("setEnabled 被拒后 busy 归零") { actions.busy.value == 0 }
        assertTrue("后置 repair 也不得改本地开关", prefs.enabled)
        assertEquals("被拒不等于已关闭，不刷新列表", 0, backend.refreshCalls.get())

        val forgotten = runCatching { actions.forget() }
        assertTrue(forgotten.isFailure)
        assertTrue("引擎没确认删除时不得清钥匙", prefs.paired)
        assertEquals("nas-token", prefs.token)
        assertEquals("http://192.168.1.5:8787", prefs.base)
    }

    @Test
    fun `setEnabled(false) confirmed by server flips switch without forgetting pairing`() = runBlocking {
        val prefs = MemoryPrefs(enabled = true)
        var calls = 0
        val backend = FakeBackend(scope) { _, _, _ ->
            calls++
            if (calls == 1) {
                jsonObj("ok" to true, "mcp" to jsonObj("changed" to true, "keptManual" to false))
            } else {
                jsonObj("ok" to true, "mcp" to jsonObj("changed" to true))
            }
        }
        val actions = NasActions(backend, prefs)

        actions.setEnabled(false)
        assertFalse(prefs.enabled)
        assertTrue("关闭总开关不是忘记配对，钥匙必须保留", prefs.paired)
        assertEquals("nas-token", prefs.token)
        assertEquals(1, backend.refreshCalls.get())

        // 与 forget 同一判据：只有 keptManual == true 才算未确认删除；mcp 字段缺失不当作冲突。
        prefs.enabled = true
        actions.setEnabled(false)
        assertFalse(prefs.enabled)
        assertTrue(prefs.paired)
        assertEquals(2, backend.refreshCalls.get())
        assertEquals(0, backend.repairNotices.get())
    }

    @Test
    fun `forget keeps existing keptManual guard and never schedules repair`() = runBlocking {
        val prefs = MemoryPrefs(enabled = true, mode = "strong")
        val manualKept = java.util.concurrent.atomic.AtomicBoolean(true)
        val backend = FakeBackend(scope) { _, _, _ ->
            val kept = manualKept.get()
            jsonObj("ok" to true, "mcp" to jsonObj("changed" to !kept, "keptManual" to kept))
        }
        val actions = NasActions(backend, prefs)

        val failed = runCatching { actions.forget() }
        assertTrue(failed.isFailure)
        assertTrue(failed.exceptionOrNull() is IllegalStateException)
        assertEquals(StringsSettings.NAS_MCP_CONFLICT, failed.exceptionOrNull()?.message)
        assertTrue(prefs.paired)
        assertTrue(prefs.enabled)
        assertEquals("nas-token", prefs.token)
        assertEquals(0, backend.refreshCalls.get())
        val callsAfterFailure = backend.syncCalls.size
        delay(120)
        assertEquals("forget 失败不得触发 repair", callsAfterFailure, backend.syncCalls.size)
        assertEquals(0, actions.busy.value)

        manualKept.set(false)
        actions.forget()
        assertFalse(prefs.paired)
        assertFalse(prefs.enabled)
        assertEquals("", prefs.base)
        assertEquals("", prefs.token)
        assertEquals("strong", prefs.mode)
        assertEquals(1, backend.refreshCalls.get())
        assertEquals(0, backend.repairNotices.get())
        assertEquals(callsAfterFailure + 1, backend.syncCalls.size)
    }

    @Test
    fun `pair passes null expected on first pair and old pairing on re-pair`() = runBlocking {
        val prefs = MemoryPrefs(base = "", token = "", name = "", enabled = false)
        val expectedSeen = java.util.concurrent.atomic.AtomicReference<JsonObject?>(null)
        val nextSeen = java.util.concurrent.atomic.AtomicReference<JsonObject?>(null)
        val backend = FakeBackend(scope) { _, expected, next ->
            expectedSeen.set(expected)
            nextSeen.set(next)
            jsonObj("ok" to true, "mcp" to jsonObj("changed" to true, "keptManual" to false))
        }
        val actions = NasActions(backend, prefs)
        assertFalse(prefs.paired)
        assertTrue(actions.expectedMcp() == null)

        actions.pair("http://192.168.1.20:8787/", "first-token", "strong", "nas-a")
        assertTrue("首配不应拿新配置去认领旧条目，expected 必须为 null", expectedSeen.get() == null)
        val firstConfig = nextSeen.get()
        assertTrue(firstConfig != null)
        assertEquals("http://192.168.1.20:8787", prefs.base)
        assertEquals("first-token", prefs.token)
        assertEquals("strong", prefs.mode)
        assertEquals("nas-a", prefs.name)
        assertTrue(prefs.enabled)

        actions.pair("http://192.168.1.30:8787/", "second-token", "strong", "nas-b")
        assertEquals("换 NAS 时必须拿当前旧配对认领", firstConfig, expectedSeen.get())
        assertEquals("http://192.168.1.30:8787", prefs.base)
        assertEquals("second-token", prefs.token)
        assertEquals(2, backend.refreshCalls.get())
        assertEquals(0, actions.busy.value)
    }

    @Test
    fun `pair failure does not write prefs or enable switch`() = runBlocking {
        val prefs = MemoryPrefs(base = "", token = "", name = "", enabled = false)
        val failOnce = java.util.concurrent.atomic.AtomicBoolean(true)
        val backend = FakeBackend(scope) { _, _, _ ->
            if (failOnce.getAndSet(false)) error("server rejected")
            jsonObj("ok" to true, "mcp" to jsonObj("changed" to true, "keptManual" to false))
        }
        val actions = NasActions(backend, prefs)

        val failed = runCatching { actions.pair("http://192.168.1.20:8787/", "first-token", "necessary", "nas-a") }
        assertTrue(failed.isFailure)
        assertFalse(prefs.paired)
        assertFalse(prefs.enabled)
        assertEquals("", prefs.token)
        assertEquals(0, backend.refreshCalls.get())
        await("pair 失败后 busy 归零") { actions.busy.value == 0 }
        assertFalse(prefs.paired)
        assertFalse(prefs.enabled)
    }
}
